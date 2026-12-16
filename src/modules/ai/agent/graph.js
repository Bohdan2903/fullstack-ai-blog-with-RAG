import { StateGraph, Annotation, START, END, messagesStateReducer, getWriter } from '@langchain/langgraph';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { getConfig } from '../config.ts';
import { createRetriever } from '../rag/retriever.ts';
import { createTools } from './tools.js';
import {
  NOT_FOUND_ANSWER,
  REWRITE_PROMPT,
  GRADE_PROMPT,
  buildAnswerPrompt,
  limitNote,
} from './prompts.js';

// LangGraph agent (docs/ai/ARCHITECTURE.md section 3).
//   START -> rewrite -> retrieve -> grade -> agent <-> tools (ToolNode) -> END
//                                       \-> not_found -> END
// grade goes to agent when the excerpts are relevant, or when only the tools can answer
// (questions about authors, post lists, a post by title); otherwise straight to not_found.
// Per-turn fields (question, searchQuery, hits, sources, steps, answer, relevant, needsTools, limited) are plain
// last-value channels. The caller resets them on every invoke, because the checkpointer would
// otherwise carry the previous turn's values into the next one. Only `messages` accumulates.

const GraphState = Annotation.Root({
  messages: Annotation({ reducer: messagesStateReducer, default: () => [] }),
  question: Annotation({ default: () => '' }),
  searchQuery: Annotation({ default: () => '' }),
  hits: Annotation({ default: () => [] }),
  sources: Annotation({ default: () => [] }),
  relevant: Annotation({ default: () => false }),
  needsTools: Annotation({ default: () => false }),
  steps: Annotation({ default: () => 0 }),
  limited: Annotation({ default: () => false }),
  answer: Annotation({ default: () => '' }),
});

const RewriteSchema = z.object({ query: z.string().min(1).max(500) });
// relevant: the excerpts help. needsTools: the excerpts do not help, but the question is about the
// blog itself (an author, a list of posts, a post by title), which the tools can answer.
const GradeSchema = z.object({ relevant: z.boolean(), needsTools: z.boolean() });

// Input for one turn. Pass it to graph.invoke or graph.stream on every call.
export function turnInput(question) {
  return {
    messages: [new HumanMessage(question)],
    question,
    searchQuery: '',
    hits: [],
    sources: [],
    relevant: false,
    needsTools: false,
    steps: 0,
    limited: false,
    answer: '',
  };
}

export function textOf(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

// Keeps only [n] markers that point at an existing source (AC-10).
export function keepValidCitations(text, sourceCount) {
  return text.replace(/\[(\d+)\]/g, (marker, n) => {
    const i = Number(n);
    return i >= 1 && i <= sourceCount ? marker : '';
  });
}

// Drops AI messages whose tool calls never got a result, and tool results without their call. A turn
// that was aborted or failed between `agent` and `tools`, or that ended at the step limit with a
// call still open, leaves such a message in the checkpoint, and the API rejects the whole history.
function dropUnansweredToolCalls(messages) {
  const answered = new Set(messages.filter((m) => m?.type === 'tool').map((m) => m.tool_call_id));
  const kept = messages.filter(
    (m) => !(m?.type === 'ai' && m.tool_calls?.some((call) => !answered.has(call.id))),
  );
  const offered = new Set(kept.flatMap((m) => (m?.type === 'ai' ? (m.tool_calls ?? []).map((c) => c.id) : [])));
  return kept.filter((m) => m?.type !== 'tool' || offered.has(m.tool_call_id));
}

// The messages the answer model sees: the last `maxTurns` user turns of the thread. The cut is
// always at a user message, so a tool call is never separated from its result.
export function recentHistory(messages, maxTurns) {
  let start = 0;
  let turns = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.type !== 'human') continue;
    start = i;
    turns += 1;
    if (turns >= maxTurns) break;
  }
  // A user message directly followed by another one is a turn that never got an answer (aborted or
  // failed). It is not in the saved transcript either, so the model does not see it.
  const answered = messages.slice(start).filter((m, i, list) => !(m?.type === 'human' && list[i + 1]?.type === 'human'));
  return dropUnansweredToolCalls(answered);
}

function emit(node, status) {
  try {
    const write = getWriter();
    write?.({ type: 'step', node, status });
  } catch {
    // Not inside a streaming run (invoke, tests): nothing to emit.
  }
}

function formatHits(hits) {
  return hits.map((h, i) => `[${i + 1}] ${h.title} (${h.author}): ${h.text.slice(0, 2000)}`).join('\n\n');
}

function sourceList(sources) {
  return sources.map((s, i) => `[${i + 1}] ${s.title} (${s.author})`).join('\n');
}

export function createAgentGraph({ deps }) {
  const cfg = getConfig();
  const retriever = createRetriever({ vectorStore: deps.vectorStore, embeddings: deps.embeddings });
  const tools = createTools({ posts: deps.posts, retriever });
  const toolNode = new ToolNode(tools);

  async function rewrite(state) {
    emit('rewrite', 'running');
    const previous = state.messages.slice(0, -1).slice(-2).map(textOf).filter(Boolean).join('\n');
    // The first message of a thread is already self-contained: search with it as is and save a
    // model call. Rewriting only matters for follow-ups like "and what about the chunk size?".
    if (!previous) {
      emit('rewrite', 'done');
      return { searchQuery: state.question };
    }
    const model = deps.chatModel({ effort: 'low' }).withStructuredOutput(RewriteSchema, { method: 'jsonSchema' });
    const result = await model.invoke([
      new SystemMessage(REWRITE_PROMPT),
      new HumanMessage(`Previous messages:\n${previous || '(none)'}\n\nLatest message:\n${state.question}`),
    ]);
    emit('rewrite', 'done');
    return { searchQuery: result?.query?.trim() || state.question };
  }

  async function retrieve(state) {
    emit('retrieve', 'running');
    const hits = await retriever.search(state.searchQuery || state.question, { k: cfg.topK });
    emit('retrieve', 'done');
    return {
      hits,
      sources: hits.map((h) => ({ postId: h.postId, title: h.title, author: h.author })),
    };
  }

  async function grade(state) {
    emit('grade', 'running');
    // Graded even with no hits: a question about an author or the list of posts can still be
    // answered by the tools (and an empty or missing vector index returns no hits at all).
    const model = deps.chatModel({ effort: 'low' }).withStructuredOutput(GradeSchema, { method: 'jsonSchema' });
    const result = await model.invoke([
      new SystemMessage(GRADE_PROMPT),
      new HumanMessage(`Question: ${state.question}\n\nExcerpts:\n${formatHits(state.hits) || '(none)'}`),
    ]);
    emit('grade', 'done');
    const relevant = Boolean(result?.relevant);
    if (relevant) return { relevant, needsTools: false };
    // Unrelated excerpts are dropped, so the agent works from tool results only and never cites them.
    return { relevant, needsTools: Boolean(result?.needsTools), hits: [], sources: [] };
  }

  async function notFound() {
    emit('not_found', 'done');
    return {
      answer: NOT_FOUND_ANSWER,
      sources: [],
      messages: [new AIMessage(NOT_FOUND_ANSWER)],
    };
  }

  async function agent(state) {
    emit('answer', 'running');
    const limitReached = state.steps >= cfg.maxSteps;
    const system = new SystemMessage(
      buildAnswerPrompt({ sourcesList: sourceList(state.sources), context: formatHits(state.hits) }),
    );
    const chat = deps.chatModel({ effort: 'medium' });
    // At the step limit the model must answer from what it already has. The tools stay defined
    // (the history holds tool_use/tool_result blocks, and the API rejects those without tools),
    // but tool_choice "none" stops new calls. Opus 5.5 accepts "none"; only "any"/named are refused.
    const model = chat.bindTools(tools, limitReached ? { tool_choice: 'none' } : {});
    const response = await model.invoke([system, ...recentHistory(state.messages, cfg.historyTurns)]);
    emit('answer', 'done');

    if (!limitReached && response.tool_calls?.length) {
      return { messages: [response] };
    }
    let answer = keepValidCitations(textOf(response).trim(), state.sources.length);
    if (limitReached && !answer) {
      answer = 'I could not finish an answer within the search limit.';
    }
    if (limitReached) {
      answer = `${answer}\n\n${limitNote(cfg.maxSteps)}`.trim();
    }
    return { messages: [response], answer, limited: limitReached };
  }

  async function tools_(state) {
    emit('tools', 'running');
    const result = await toolNode.invoke({ messages: state.messages });
    const sources = [...state.sources];
    for (const msg of result.messages) {
      for (const s of msg.artifact?.sources ?? []) {
        if (!sources.some((x) => x.postId === s.postId)) sources.push(s);
      }
    }
    // Tool results carry their citation numbers, so the model can cite them as [n].
    const messages = result.messages.map((msg) => {
      const cited = (msg.artifact?.sources ?? []).map((s) => {
        const n = sources.findIndex((x) => x.postId === s.postId) + 1;
        return `[${n}] ${s.title} (${s.author})`;
      });
      const content = cited.length ? `${msg.content}\nCite as: ${cited.join('; ')}` : msg.content;
      return new ToolMessage({ content, tool_call_id: msg.tool_call_id, name: msg.name });
    });
    emit('tools', 'done');
    return { messages, sources, steps: state.steps + 1 };
  }

  const routeAfterGrade = (state) => (state.relevant || state.needsTools ? 'agent' : 'not_found');
  const routeAfterAgent = (state) => {
    const last = state.messages.at(-1);
    // After the step limit the answer is final even if the model still asks for a tool.
    if (state.limited) return END;
    return last?.tool_calls?.length ? 'tools' : END;
  };

  return new StateGraph(GraphState)
    .addNode('rewrite', rewrite)
    .addNode('retrieve', retrieve)
    .addNode('grade', grade)
    .addNode('not_found', notFound)
    .addNode('agent', agent)
    .addNode('tools', tools_)
    .addEdge(START, 'rewrite')
    .addEdge('rewrite', 'retrieve')
    .addEdge('retrieve', 'grade')
    .addConditionalEdges('grade', routeAfterGrade, ['agent', 'not_found'])
    .addEdge('not_found', END)
    .addConditionalEdges('agent', routeAfterAgent, ['tools', END])
    .addEdge('tools', 'agent');
}

// Compiled graph. With `memory` (the default) it has the checkpointer, so each thread_id keeps its
// history; without it nothing is stored, for one-off questions that have no thread.
export async function buildGraph(deps, { memory = true } = {}) {
  if (!memory) return createAgentGraph({ deps }).compile();
  const checkpointer = await deps.checkpointer;
  return createAgentGraph({ deps }).compile({ checkpointer });
}

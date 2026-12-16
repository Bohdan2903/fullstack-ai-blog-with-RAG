import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { ToolMessage } from '@langchain/core/messages';
import { buildGraph, turnInput, keepValidCitations } from '../src/modules/ai/agent/graph.ts';
import { NOT_FOUND_ANSWER } from '../src/modules/ai/agent/prompts.ts';
import { scriptedChat, standardScript, memoryWorld, baseEnv, textOfMessage } from './fakes.js';

const POSTS = [
  { _id: 'p1', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day and purr.' },
  { _id: 'p2', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks and love fetch.' },
  { _id: 'p3', author: 'Ann', title: 'Rust', content: 'Rust gives memory safety without a garbage collector.' },
];

async function graphWith(script, posts = POSTS) {
  const world = await memoryWorld(posts);
  const chat = scriptedChat(script);
  const graph = await buildGraph({
    chatModel: chat.chatModel,
    embeddings: world.embeddings,
    vectorStore: world.vectorStore,
    posts: world.posts,
    checkpointer: new MemorySaver(),
  });
  return { graph, chat, world };
}

const run = (graph, question, threadId = 't-1') =>
  graph.invoke(turnInput(question), { configurable: { thread_id: threadId } });

let restoreEnv;
beforeEach(() => {
  restoreEnv = baseEnv();
});
afterEach(() => restoreEnv());

describe('AC-8 not relevant path', () => {
  test('ends on not-found without calling the answer model', async () => {
    const { graph, chat } = await graphWith(standardScript({ relevant: false }));
    const state = await run(graph, 'What is the boiling point of tungsten?');

    assert.equal(chat.of('answer').length, 0, 'answer node must not call the model');
    assert.match(state.answer, /could not find/i);
    assert.equal(state.answer, NOT_FOUND_ANSWER);
    assert.deepEqual(state.sources, []);
  });

  test('grading runs with low effort and structured output', async () => {
    const { graph, chat } = await graphWith(standardScript({ relevant: false }));
    await run(graph, 'Tungsten?');
    const grade = chat.of('structured').find((c) => c.keys.includes('relevant'));
    assert.equal(grade.effort, 'low');
  });

  test('the first message is searched as is; a follow-up is rewritten with low effort', async () => {
    const { graph, chat } = await graphWith(standardScript({ relevant: false }));
    await run(graph, 'Tungsten?');
    const rewritesAfterFirst = chat.of('structured').filter((c) => c.keys.includes('query'));
    assert.equal(rewritesAfterFirst.length, 0, 'no rewrite call without history');

    await run(graph, 'And its melting point?');
    const rewrites = chat.of('structured').filter((c) => c.keys.includes('query'));
    assert.equal(rewrites.length, 1);
    assert.equal(rewrites[0].effort, 'low');
  });
});

describe('author and list questions reach the tools', () => {
  test('excerpts not relevant but needsTools: the agent calls posts_by_author and cites it', async () => {
    const script = standardScript({
      relevant: false,
      needsTools: true,
      answers: [
        { toolCalls: [{ name: 'posts_by_author', args: { author: 'ann' }, id: 'call_author' }] },
        { text: 'Ann wrote Cats and Rust [1][2].' },
      ],
    });
    const { graph, chat } = await graphWith(script);
    const state = await run(graph, 'Which posts did Ann write?');

    const answerCalls = chat.of('answer');
    assert.equal(answerCalls.length, 2, 'agent runs, calls the tool, then answers');
    assert.equal(answerCalls[0].toolsBound, true);
    const toolMsg = state.messages.find((m) => m.name === 'posts_by_author');
    assert.match(toolMsg.content, /Cats/);
    assert.match(toolMsg.content, /Rust/, 'author match is case-insensitive');
    assert.deepEqual(state.sources.map((s) => s.title).sort(), ['Cats', 'Rust']);
    assert.equal(state.answer, 'Ann wrote Cats and Rust [1][2].');
  });

  test('irrelevant excerpts are dropped on the tools path, so they cannot be cited', async () => {
    const script = standardScript({ relevant: false, needsTools: true, answers: [{ text: 'No idea.' }] });
    const { graph, chat } = await graphWith(script);
    await run(graph, 'How many posts are there?');

    const system = chat.of('answer')[0].messages[0].content;
    assert.match(system, /Retrieved excerpts:\n\(none\)/);
  });

  test('a question with no hits is still graded (a missing index must not block the tools)', async () => {
    const script = standardScript({ relevant: false, needsTools: false });
    const { graph, chat } = await graphWith(script, []);
    const state = await run(graph, 'Which posts did Ann write?');

    assert.equal(chat.of('structured').filter((c) => c.keys.includes('relevant')).length, 1);
    assert.equal(state.answer, NOT_FOUND_ANSWER);
  });
});

describe('AC-9 relevant path with a tool call', () => {
  test('get_post is called, and the fetched post appears in sources', async () => {
    const script = standardScript({
      relevant: true,
      answers: [
        { toolCalls: [{ name: 'get_post', args: { postId: 'p2' }, id: 'call_a' }] },
        { text: 'Dogs need daily walks [1].' },
      ],
    });
    const { graph, chat } = await graphWith(script);
    const state = await run(graph, 'Tell me about dogs');

    assert.equal(chat.of('answer').length, 2, 'answer node runs before and after the tool');
    assert.ok(state.sources.some((s) => s.postId === 'p2' && s.title === 'Dogs'));
    assert.match(state.answer, /daily walks/);
    const tool = state.messages.find((m) => m instanceof ToolMessage);
    assert.ok(tool, 'a ToolMessage was added to the state');
  });

  test('the answer model gets tools bound, and effort medium', async () => {
    const { graph, chat } = await graphWith(standardScript({ relevant: true, answers: [{ text: 'ok' }] }));
    await run(graph, 'Cats?');
    const [answer] = chat.of('answer');
    assert.equal(answer.toolsBound, true);
    assert.equal(answer.effort, 'medium');
  });
});

describe('AC-10 citation markers', () => {
  test('keepValidCitations drops markers without a source and keeps the rest', () => {
    assert.equal(keepValidCitations('A [1] and B [7] and C [2].', 2), 'A [1] and B  and C [2].');
    assert.equal(keepValidCitations('no markers', 0), 'no markers');
    assert.equal(keepValidCitations('[0] [1]', 1), ' [1]');
  });

  test('the final answer never contains a marker without a source', async () => {
    const { graph } = await graphWith(
      standardScript({ relevant: true, answers: [{ text: 'Cats sleep [1] and dogs run [9].' }] }),
    );
    const state = await run(graph, 'Cats and dogs?');
    const markers = [...state.answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    for (const n of markers) assert.ok(n >= 1 && n <= state.sources.length, `marker [${n}] has no source`);
    assert.ok(!state.answer.includes('[9]'));
  });
});

describe('AC-11 memory per thread', () => {
  test('a second turn on the same thread sees the first question and answer', async () => {
    const script = standardScript({
      relevant: true,
      answers: [{ text: 'Cats sleep most of the day.' }, { text: 'They purr too.' }],
    });
    const { graph, chat } = await graphWith(script);
    await run(graph, 'Tell me about cats', 'thread-mem');
    await run(graph, 'And what else do they do?', 'thread-mem');

    const [, second] = chat.of('answer');
    const seen = second.messages.map(textOfMessage).join('\n');
    assert.match(seen, /Tell me about cats/, 'first question is in the second model input');
    assert.match(seen, /Cats sleep most of the day/, 'first answer is in the second model input');
    assert.match(seen, /And what else do they do/);
  });

  test('a different thread does not see the first conversation', async () => {
    const script = standardScript({
      relevant: true,
      answers: [{ text: 'First answer.' }, { text: 'Second answer.' }],
    });
    const { graph, chat } = await graphWith(script);
    await run(graph, 'Question about cats', 'thread-a');
    await run(graph, 'Question about rust', 'thread-b');
    const [, other] = chat.of('answer');
    assert.doesNotMatch(other.messages.map(textOfMessage).join('\n'), /Question about cats/);
  });
});

describe('AC-12 step limit', () => {
  test('stops after AI_MAX_STEPS tool rounds with a note and does not throw', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ AI_MAX_STEPS: '2' });
    const endless = (call) => {
      if (call.kind === 'structured') return standardScript({ relevant: true })(call);
      if (call.toolsBound) return { toolCalls: [{ name: 'list_posts', args: {}, id: `c${Math.random()}` }] };
      return { text: 'Partial answer [1].' };
    };
    const { graph, chat } = await graphWith(endless);
    const state = await run(graph, 'Keep searching');

    assert.equal(state.limited, true);
    assert.equal(state.steps, 2);
    assert.match(state.answer, /Partial answer/);
    assert.match(state.answer, /limited to 2 tool steps/);
    const toolCallRounds = chat.of('answer').filter((c) => c.toolsBound).length;
    assert.equal(toolCallRounds, 2, 'tools were offered only for the allowed rounds');
  });
});

describe('AC-13 tool output truncation', () => {
  test('a long post reaches the model cut to 2000 characters', async () => {
    const long = { _id: 'big', author: 'Ann', title: 'Long', content: 'x'.repeat(5000) };
    const script = standardScript({
      relevant: true,
      answers: [
        { toolCalls: [{ name: 'get_post', args: { postId: 'big' }, id: 'call_big' }] },
        { text: 'Read it.' },
      ],
    });
    const { graph, chat } = await graphWith(script, [...POSTS, long]);
    await run(graph, 'Summarize the long post');

    const [, afterTool] = chat.of('answer');
    const toolText = afterTool.messages
      .filter((m) => m instanceof ToolMessage)
      .map((m) => textOfMessage(m))
      .join('\n');
    const longestRun = Math.max(...[...toolText.matchAll(/x+/g)].map((m) => m[0].length));
    assert.ok(longestRun > 0, 'the tool result was sent');
    assert.ok(longestRun <= 2000, `expected at most 2000 chars of post text, got ${longestRun}`);
  });
});

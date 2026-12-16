import { Embeddings } from '@langchain/core/embeddings';
import type { FeatureExtractionPipeline } from '@huggingface/transformers';
import { getConfig } from '../config.ts';

// Local sentence embeddings (no API key). The model is downloaded on first use and kept for the
// process lifetime. @huggingface/transformers is imported lazily so importing this file is cheap.
export class LocalEmbeddings extends Embeddings {
  model: string;
  dimensions: number;
  private extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

  constructor({ model = getConfig().embeddingModel, dimensions = getConfig().embeddingDims } = {}) {
    super({});
    this.model = model;
    this.dimensions = dimensions;
  }

  async #extractor(): Promise<FeatureExtractionPipeline> {
    this.extractorPromise ??= import('@huggingface/transformers').then(
      ({ pipeline }) => pipeline('feature-extraction', this.model) as Promise<FeatureExtractionPipeline>,
    );
    try {
      return await this.extractorPromise;
    } catch (err) {
      this.extractorPromise = null; // allow a retry after a failed download
      throw err;
    }
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const extractor = await this.#extractor();
    const output = await extractor(texts, { pooling: 'mean', normalize: true });
    const vectors = output.tolist() as number[][];
    for (const v of vectors) {
      if (v.length !== this.dimensions) {
        throw new Error(`Embedding size ${v.length} does not match ${this.dimensions}. Check AI_EMBEDDING_MODEL.`);
      }
    }
    return vectors;
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.embedDocuments([text]);
    if (!vector) throw new Error('The embedder returned no vector');
    return vector;
  }
}

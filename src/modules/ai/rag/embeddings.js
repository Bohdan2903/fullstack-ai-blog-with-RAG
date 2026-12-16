import { Embeddings } from '@langchain/core/embeddings';
import { getConfig } from '../config.js';

// Local sentence embeddings (no API key). The model is downloaded on first use and kept for the
// process lifetime. @huggingface/transformers is imported lazily so importing this file is cheap.
export class LocalEmbeddings extends Embeddings {
  constructor({ model = getConfig().embeddingModel, dimensions = getConfig().embeddingDims } = {}) {
    super({});
    this.model = model;
    this.dimensions = dimensions;
    this.extractorPromise = null;
  }

  async #extractor() {
    this.extractorPromise ??= import('@huggingface/transformers').then(({ pipeline }) =>
      pipeline('feature-extraction', this.model),
    );
    try {
      return await this.extractorPromise;
    } catch (err) {
      this.extractorPromise = null; // allow a retry after a failed download
      throw err;
    }
  }

  async embedDocuments(texts) {
    if (texts.length === 0) return [];
    const extractor = await this.#extractor();
    const output = await extractor(texts, { pooling: 'mean', normalize: true });
    const vectors = output.tolist();
    for (const v of vectors) {
      if (v.length !== this.dimensions) {
        throw new Error(
          `Embedding size ${v.length} does not match ${this.dimensions}. Check AI_EMBEDDING_MODEL.`,
        );
      }
    }
    return vectors;
  }

  async embedQuery(text) {
    const [vector] = await this.embedDocuments([text]);
    return vector;
  }
}

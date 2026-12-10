import fs from "node:fs";
import path from "node:path";
import { getConfig, paths } from "../config.js";

export function makeStorePaths(projectName) {
  const name = projectName || "default";
  return {
    indexHeaderPath: path.join(paths.indexesDir, `${name}.index.json`),
    vectorBinPath: path.join(paths.indexesDir, `${name}.vec`),
    metadataPath: path.join(paths.metadataDir, `${name}.json`),
  };
}

export class VectorStore {
  constructor(projectName = null, embedDim = getConfig().embedDim) {
    this.projectName = projectName || "default";
    this.embedDim = embedDim;
    this.vectors = []; // Array of Float32Array
    this.metadata = [];
    this.index = {
      ntotal: 0,
      d: embedDim,
    };
  }

  addEmbeddings(embeddings, chunks) {
    if (!embeddings || embeddings.length === 0) {
      throw new Error("No embeddings provided.");
    }

    const first = embeddings[0];
    this.embedDim = first.length || this.embedDim;
    this.vectors = embeddings.map((vec) => (vec instanceof Float32Array ? vec : Float32Array.from(vec)));
    this.metadata = Array.isArray(chunks) ? [...chunks] : [];
    this.index = {
      ntotal: this.vectors.length,
      d: this.embedDim,
    };
  }

  save() {
    fs.mkdirSync(paths.indexesDir, { recursive: true });
    fs.mkdirSync(paths.metadataDir, { recursive: true });

    const { indexHeaderPath, vectorBinPath, metadataPath } = makeStorePaths(this.projectName);
    const dim = this.embedDim;
    const count = this.vectors.length;
    const packed = new Float32Array(count * dim);
    for (let i = 0; i < count; i++) {
      packed.set(this.vectors[i].subarray(0, dim), i * dim);
    }

    fs.writeFileSync(
      indexHeaderPath,
      JSON.stringify({ dim, ntotal: count, savedAt: new Date().toISOString() }),
      "utf8"
    );
    fs.writeFileSync(vectorBinPath, Buffer.from(packed.buffer));
    fs.writeFileSync(metadataPath, JSON.stringify(this.metadata), "utf8");
  }

  load() {
    const { indexHeaderPath, vectorBinPath, metadataPath } = makeStorePaths(this.projectName);

    this.vectors = [];
    this.metadata = [];
    this.index = { ntotal: 0, d: this.embedDim };

    if (fs.existsSync(indexHeaderPath) && fs.existsSync(vectorBinPath)) {
      const header = JSON.parse(fs.readFileSync(indexHeaderPath, "utf8"));
      const dim = Number(header.dim) || this.embedDim;
      const count = Number(header.ntotal) || 0;
      const rawBuf = fs.readFileSync(vectorBinPath);
      const floatView = new Float32Array(
        rawBuf.buffer,
        rawBuf.byteOffset,
        Math.floor(rawBuf.byteLength / 4)
      );

      this.embedDim = dim;
      for (let i = 0; i < count; i++) {
        const start = i * dim;
        if (start + dim <= floatView.length) {
          this.vectors.push(floatView.slice(start, start + dim));
        }
      }
      this.index = { ntotal: this.vectors.length, d: dim };
    }

    if (fs.existsSync(metadataPath)) {
      this.metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
      if (this.index.ntotal === 0 && this.metadata.length > 0 && !fs.existsSync(vectorBinPath)) {
        this.index.ntotal = 0;
      }
    }
  }

  searchWithScores(queryEmbedding, topK = 8) {
    if (this.index.ntotal === 0 || this.vectors.length === 0) {
      return { indices: [], distances: [] };
    }

    const qVec =
      queryEmbedding instanceof Float32Array
        ? queryEmbedding
        : Float32Array.from(queryEmbedding || []);

    if (qVec.length !== this.embedDim) {
      throw new Error(
        `Query embedding dimension ${qVec.length} does not match index dimension ${this.embedDim}`
      );
    }

    const scored = [];
    const dim = this.embedDim;
    for (let i = 0; i < this.vectors.length; i++) {
      const v = this.vectors[i];
      let l2 = 0;
      for (let j = 0; j < dim; j++) {
        const diff = qVec[j] - v[j];
        l2 += diff * diff;
      }
      scored.push([i, l2]);
    }

    scored.sort((a, b) => a[1] - b[1]);
    const k = Math.min(topK, scored.length);
    return {
      indices: scored.slice(0, k).map(([idx]) => idx),
      distances: scored.slice(0, k).map(([, dist]) => dist),
    };
  }

  search(queryEmbedding, topK = 4) {
    const { indices } = this.searchWithScores(queryEmbedding, topK);
    return indices
      .filter((idx) => idx >= 0 && idx < this.metadata.length)
      .map((idx) => this.metadata[idx]);
  }
}

import type { Plugin } from 'vite';

export const FRONTEND_CHUNK_LIMIT_BYTES = 1_200_000;

interface FrontendChunk {
  fileName: string;
  code: string;
  moduleIds: readonly string[];
}

export function frontendSizeReport(chunks: readonly FrontendChunk[]) {
  const appChunks = chunks.filter(chunk => chunk.moduleIds.some(moduleId => moduleId.replaceAll('\\', '/').endsWith('/src/App.tsx')));
  if (appChunks.length !== 1) throw new Error('前端体积门无法唯一定位 src/App.tsx，已停止构建。');
  const measured = chunks.map(chunk => ({ fileName: chunk.fileName, bytes: Buffer.byteLength(chunk.code, 'utf8') }))
    .sort((left, right) => left.fileName.localeCompare(right.fileName, 'en'));
  const exceeded = measured.filter(chunk => chunk.bytes > FRONTEND_CHUNK_LIMIT_BYTES);
  if (exceeded.length) {
    throw new Error(`前端 chunk 体积超限：${exceeded.map(chunk => `${chunk.fileName}=${chunk.bytes}字节`).join('；')}；上限${FRONTEND_CHUNK_LIMIT_BYTES}字节。`);
  }
  return {
    schemaVersion: 1,
    limitBytes: FRONTEND_CHUNK_LIMIT_BYTES,
    app: measured.find(chunk => chunk.fileName === appChunks[0].fileName)!,
    totalJavaScriptBytes: measured.reduce((total, chunk) => total + chunk.bytes, 0),
    chunks: measured,
  };
}

export function frontendSizeBudgetPlugin(): Plugin {
  return {
    name: 'codeghost-frontend-size-budget',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const chunks = Object.values(bundle).filter(output => output.type === 'chunk');
        let report;
        try {
          report = frontendSizeReport(chunks);
        } catch (error) {
          this.error(error instanceof Error ? error.message : String(error));
        }
        this.emitFile({ type: 'asset', fileName: 'frontend-size-budget.json', source: JSON.stringify(report, null, 2) + '\n' });
      },
    },
  };
}

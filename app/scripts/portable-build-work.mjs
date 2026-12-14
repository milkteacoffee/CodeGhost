const FILE_CONCURRENCY = 4;

export async function mapBuildFiles(items, operation) {
  const results = new Array(items.length);
  let nextIndex = 0;
  let failed = false;
  let failure;
  await Promise.all(Array.from({ length: Math.min(FILE_CONCURRENCY, items.length) }, async () => {
    while (!failed && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await operation(items[index], index);
      } catch (error) {
        if (!failed) {
          failure = error;
        }
        failed = true;
      }
    }
  }));
  if (failed) {
    throw failure;
  }
  return results;
}

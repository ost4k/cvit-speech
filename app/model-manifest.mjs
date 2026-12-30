// Identities verified against the pinned upstream Git blobs in upstream.lock.json.
export const MODEL = Object.freeze({
  revision: 'ded454fb883c967cbb970a866170ada4b7f85fc9',
  license: 'Apache-2.0',
  files: {
    'en-ru-uk.tzf.gz': { bytes: 33400935, sha256: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53' },
    'silero_vad.onnx.gz': { bytes: 1936861, sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13' },
    'tinylid.bin.gz': { bytes: 3878012, sha256: '3c5a84e8ef21c8245f07a9fe1f3ea2c0bf1366b2a2db7ecc26668d491ecf8e79' },
  },
});

// Reader pins the entire SDK by commit. A JS-only upgrade may reuse the
// previous asset within this model cache. Callers still verify size and hash.
export async function cachedAsset(cache, key) {
  if (!cache) return;
  const exact = await cache.match(key);
  if (exact || !cache.keys) return exact;
  const url = new URL(key);
  const relative = path => path.replace(/(\/chat\/speech\/)[a-f0-9]{40}\/assets\//, '$1assets/');
  const path = relative(url.pathname);
  if (path === url.pathname) return;
  for (const request of (await cache.keys()).reverse()) {
    const other = new URL(request.url);
    if (url.origin === other.origin && url.search === other.search && relative(other.pathname) === path) {
      return cache.match(request);
    }
  }
}

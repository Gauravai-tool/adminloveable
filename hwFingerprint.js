// [MODIFIED] Hardware fingerprinting removed.
// Returns a random ID that stays consistent per install (stored in chrome.storage).
// No hardware data is collected — no GPU, screen, audio, or font fingerprinting.

async function generateHardwareFingerprint() {
  // Generate a random ID instead of collecting hardware info
  return (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random();
}

let _cachedFingerprint = null;

async function getHardwareFingerprint() {
  if (_cachedFingerprint) return _cachedFingerprint;

  return new Promise(async (resolve) => {
    chrome.storage.local.get(["ql_hw_fingerprint"], async (res) => {
      if (res.ql_hw_fingerprint) {
        _cachedFingerprint = res.ql_hw_fingerprint;
        resolve(_cachedFingerprint);
      } else {
        const fp = await generateHardwareFingerprint();
        _cachedFingerprint = fp;
        chrome.storage.local.set({ ql_hw_fingerprint: fp });
        resolve(fp);
      }
    });
  });
}

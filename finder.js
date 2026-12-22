/* WanderQuest photo finder: suggests which place a photo shows, on the phone itself.
   Loaded only when someone asks for it (like catalog.js). The person's photo never leaves the device.
   A small image model (Apple's MobileCLIP S0, run by transformers.js, in half precision: the 8-bit
   version gives wrong answers) turns the photo into a fingerprint, and we compare it with
   place-vectors.json: for every place, a fingerprint of its photo in the app and of its name and
   description, made once with the same model (Dec 22 2026). Rebuild that file when places change;
   places missing from it are simply never suggested.
   Tested on 83 photos of places from Wikimedia Commons that aren't the app's own photos: with the
   city known, the right place was first for 80% and in the top three for 99%; across every city,
   first for 59% and in the top three for 73%. It only suggests; the person always confirms. */
(function () {
  const LIB = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
  const MODEL = "Xenova/mobileclip_s0";
  // "Sure" = clearly alike and clearly ahead of the next place (right 91% of the time in the test
  // with the city known, 84% across all cities).
  const SURE_SCORE = 0.6, SURE_GAP = 0.05;
  let loading = null, T = null, proc = null, vis = null, refs = null;

  function b64ToInt8(s) {
    const bin = atob(s), out = new Int8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = (bin.charCodeAt(i) << 24) >> 24;
    return out;
  }

  // Get everything ready. onProgress(0..1) while the model downloads (first time only; the browser
  // keeps it afterwards).
  function ready(onProgress, version) {
    if (loading) return loading;
    loading = (async () => {
      const files = {};
      const progress = p => {
        if (!onProgress || !p || !p.file) return;
        if (p.status === "progress" && p.total) files[p.file] = [p.loaded, p.total];
        else if (p.status === "done" && files[p.file]) files[p.file][0] = files[p.file][1];
        const all = Object.values(files); if (!all.length) return;
        const got = all.reduce((a, f) => a + f[0], 0), tot = all.reduce((a, f) => a + f[1], 0);
        onProgress(Math.min(0.99, got / tot));
      };
      const [lib, vec] = await Promise.all([
        import(LIB),
        fetch("place-vectors.json?v=" + (version || "1")).then(r => { if (!r.ok) throw new Error("vectors"); return r.json(); })
      ]);
      T = lib;
      proc = await T.AutoProcessor.from_pretrained(MODEL);
      vis = await T.CLIPVisionModelWithProjection.from_pretrained(MODEL, { dtype: vec.dtype || "fp16", progress_callback: progress });
      const dim = vec.dim, img = b64ToInt8(vec.img), txt = b64ToInt8(vec.txt), w = vec.weights;
      refs = new Map();
      vec.ids.forEach((id, i) => refs.set(id, {
        img: vec.imgScale[i] ? { v: img.subarray(i * dim, (i + 1) * dim), s: vec.imgScale[i] } : null,
        txt: vec.txtScale[i] ? { v: txt.subarray(i * dim, (i + 1) * dim), s: vec.txtScale[i] } : null
      }));
      refs.w = w;
      if (onProgress) onProgress(1);
      return true;
    })();
    loading.catch(() => { loading = null; });
    return loading;
  }

  // A photo (File/Blob) → its fingerprint (unit length).
  async function embed(file) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 512 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    const { image_embeds } = await vis(await proc(T.RawImage.fromCanvas(c)));
    const v = Float32Array.from(image_embeds.data);
    let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= n;
    return v;
  }

  const dot = (v, r) => { let d = 0; for (let i = 0; i < v.length; i++) d += v[i] * r.v[i]; return d * r.s; };

  // Rank places for a fingerprint: [{ id, score }] best first. ids: the places to consider (e.g. one
  // city's), or null for all. The score mixes "fits the place's name" (stretched to the photo
  // range) with "looks like the place's photo".
  function rank(v, ids) {
    const w = refs.w, out = [];
    for (const [id, r] of refs) {
      if (ids && !ids.includes(id)) continue;
      if (!r.txt) continue;
      const t = dot(v, r.txt) * w.txtStretch;
      out.push({ id, score: r.img ? w.img * dot(v, r.img) + w.txt * t : t });
    }
    return out.sort((a, b) => b.score - a.score);
  }
  const isSure = top => !!top[0] && top[0].score >= SURE_SCORE && (!top[1] || top[0].score - top[1].score >= SURE_GAP);

  window.WQFinder = { ready, embed, rank, isSure };
})();

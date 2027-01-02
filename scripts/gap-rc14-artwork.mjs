const folders = {portrait:"assets/portraits/",token:"assets/tokens/",full:"private-media/full-art/"};

export function rc14ImagePath(path, purpose) {
  const root = folders[purpose];
  return root && typeof path === "string" && path.startsWith(root) &&
    /^(?:[a-z\d_-]+\/)*[a-z\d._-]+\.(?:webp|png|jpe?g)$/i.test(path.slice(root.length));
}

export function rc14ProjectionBinding(binding, purpose, asset) {
  return binding?.purpose === purpose && purpose !== "full" &&
    binding.visibility === "gm-private" && binding.defaultVisible === false &&
    binding.revealPolicy === "never" && binding.grantOnlyWithProjectionOrReveal === true &&
    /^[a-f\d]{64}$/.test(binding.sha256) && rc14ImagePath(binding.sourcePath,purpose) &&
    (!asset || asset.path === binding.sourcePath && (asset.id === binding.sourceAssetId ||
      binding.sourceAssetId == null && asset.visibility === "player-revealable"));
}

export function rc14ArtworkChanges(current, installed) {
  return Object.fromEntries(Object.entries(installed).filter(([purpose,row])=>current[purpose] !== row.path)
    .map(([purpose,row])=>[purpose,row.path]));
}

export async function readRc14Image(archive, path, purpose, expected) {
  if (!rc14ImagePath(path,purpose) || !archive.paths.includes(path)) throw Error("The GAP artwork path is invalid.");
  if (expected && archive.checksum(path) !== expected) throw Error("The artwork binding and archive checksum disagree.");
  const bytes = await archive.read(path,8 * 1024 * 1024);
  const type = path.split(".").at(-1).toLowerCase();
  return new Blob([bytes],{type:"image/"+(type === "jpg" ? "jpeg" : type)});
}

export async function renderRc14Projection(archive, binding, purpose) {
  const image = await readRc14Image(archive,binding.sourcePath,purpose,binding.sha256);
  const bitmap = await createImageBitmap(image);
  try {
    if (bitmap.width * bitmap.height > 16_777_216) throw Error("The GAP artwork exceeds the decoded image size limit.");
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap,0,0);
    // Export only decoded pixels. The projection carries no source metadata or archive URL.
    const file = await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    if (!file || file.type !== "image/png") throw Error("The GAP artwork projection could not be encoded.");
    return {file,width:bitmap.width,height:bitmap.height};
  } finally { bitmap.close(); }
}

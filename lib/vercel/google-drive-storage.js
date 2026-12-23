const { googleApi, googleEnvironment } = require("./google-api");

function drivePath(fileId, query = "") {
  return `/drive/v3/files/${encodeURIComponent(fileId)}${query}`;
}

async function beginResumableUpload({ bucket, objectPath, contentType, size, existingFileId = "" }) {
  const { driveFolderId } = googleEnvironment();
  const name = String(objectPath).split("/").pop() || "upload";
  const metadata = {
    name,
    mimeType: contentType,
    ...(existingFileId ? {} : { parents: [driveFolderId] }),
    appProperties: { stockOpnameBucket: bucket }
  };
  const query = "?uploadType=resumable&fields=id,name,size,mimeType";
  const url = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}${query}`
    : `https://www.googleapis.com/upload/drive/v3/files${query}`;
  let response;
  try {
    response = await googleApi(url, {
      method: existingFileId ? "PATCH" : "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Upload-Content-Type": contentType,
        "X-Upload-Content-Length": String(size)
      },
      body: JSON.stringify(metadata)
    });
  } catch (error) {
    throw error;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Google Drive gagal memulai upload (HTTP ${response.status}).`);
  }
  const sessionUrl = response.headers.get("location");
  if (!sessionUrl || !sessionUrl.startsWith("https://www.googleapis.com/upload/drive/")) {
    throw new Error("Google Drive tidak mengembalikan URL sesi upload yang valid.");
  }
  return { url: sessionUrl };
}

async function uploadChunk({ url, start, totalSize, contents }) {
  const end = start + contents.length - 1;
  let response;
  try {
    response = await googleApi(url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(contents.length),
        "Content-Range": `bytes ${start}-${end}/${totalSize}`
      },
      body: contents
    });
  } catch (error) {
    throw error;
  }
  if (response.status === 308) {
    await response.body?.cancel();
    return { fileId: "" };
  }
  if (response.status !== 200 && response.status !== 201) {
    const text = await response.text();
    throw new Error(`Google Drive menolak bagian upload (HTTP ${response.status}): ${text.slice(0, 200)}`);
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Google Drive mengembalikan hasil upload yang tidak valid.");
  }
  if (typeof result.id !== "string" || !result.id) throw new Error("Google Drive tidak mengembalikan ID file.");
  return { fileId: result.id };
}

async function upload({ bucket, objectPath, contentType, contents, existingFileId = "" }) {
  const session = await beginResumableUpload({
    bucket, objectPath, contentType, size: contents.length, existingFileId
  });
  const result = await uploadChunk({ url: session.url, start: 0, totalSize: contents.length, contents });
  if (!result.fileId) throw new Error("Google Drive belum menyelesaikan upload file.");
  return result.fileId;
}

async function download(fileId) {
  const response = await googleApi(drivePath(fileId, "?alt=media"));
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Google Drive gagal mengunduh file (HTTP ${response.status}).`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function downloadRange(fileId, start, end) {
  const response = await googleApi(drivePath(fileId, "?alt=media"), {
    headers: { Range: `bytes=${start}-${end}` }
  });
  if (response.status !== 206 && !response.ok) {
    await response.body?.cancel();
    throw new Error(`Google Drive gagal mengunduh bagian file (HTTP ${response.status}).`);
  }
  const contents = Buffer.from(await response.arrayBuffer());
  if (contents.length === end - start + 1) return contents;
  if (response.status === 200 && contents.length > end) return contents.subarray(start, end + 1);
  throw new Error("Google Drive mengembalikan bagian file yang tidak lengkap.");
}

async function remove(fileId) {
  const response = await googleApi(drivePath(fileId), { method: "DELETE" });
  if (!response.ok && response.status !== 404) {
    await response.body?.cancel();
    throw new Error(`Google Drive gagal menghapus file (HTTP ${response.status}).`);
  }
  await response.body?.cancel();
}

module.exports = {
  beginResumableUpload,
  download,
  downloadRange,
  remove,
  startUpload: beginResumableUpload,
  upload,
  uploadChunk
};

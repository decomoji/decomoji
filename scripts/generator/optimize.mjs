import fs from "fs/promises";
import nodePath from "path";
import { losslessCompressPng, pngQuantize } from "@napi-rs/image";

// 減色の設定（以前使っていた pngquant CLI の既定値に合わせている）
// minQuality を 0 にして、品質が足りないときにエラーで止まらないようにする
const QUANTIZE_OPTIONS = { minQuality: 0, maxQuality: 100, speed: 4 };

// PNG のシグネチャ
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// .DS_Store などのゴミファイルは処理しない
const isJunk = (name) => name.startsWith(".") || name === "Thumbs.db" || name === "desktop.ini";

// PNG は減色してから可逆圧縮する。PNG 以外はそのまま返す
const optimizeImage = async (data) => {
  if (!data.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return data;
  }
  const quantized = await pngQuantize(data, QUANTIZE_OPTIONS);
  return await losslessCompressPng(quantized);
};

const optimize = async (category, dest) => {
  const path = category === "docs" ? "docs/images" : `decomoji/${category}`;
  const source = `./${path}_tmp`;
  const destination = dest ? `./${dest}/` : `./${path}/`;
  console.log(`${source}/** is optimizing...`);

  // サブフォルダも含めて拾い、出力先にはファイル名だけで書き出す
  const entries = await fs.readdir(source, {
    recursive: true,
    withFileTypes: true,
  });
  const files = entries
    .filter((entry) => entry.isFile() && !isJunk(entry.name))
    .map((entry) => nodePath.join(entry.parentPath, entry.name));

  await fs.mkdir(destination, { recursive: true });
  await Promise.all(
    files.map(async (file) => {
      try {
        const data = await optimizeImage(await fs.readFile(file));
        await fs.writeFile(nodePath.join(destination, nodePath.basename(file)), data);
      } catch (error) {
        error.message = `Error occurred when handling file: ${file}\n\n${error.message}`;
        throw error;
      }
    }),
  );
  console.log(`./${path}/** has been optimized! (${files.length} files)`);
};

optimize(process.argv[2], process.argv[3]);

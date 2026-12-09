import fs from "fs/promises";
import path from "path";

// fs.writeFileSync() を try catch する
export const writeJsonFile = async (buffer, filepath) => {
  try {
    const data = JSON.stringify(buffer, null, 2);
    // 出力先ディレクトリ（logs など）が無いと書き込みに失敗するので、先に作っておく
    await fs.mkdir(path.dirname(filepath), { recursive: true });
    await fs.writeFile(`${filepath}`, data).catch((error) => {
      console.error(error);
      throw error;
    });

    const parsedData = JSON.parse(data);
    const parsedDataType = Object.prototype.toString.call(parsedData);
    switch (parsedDataType) {
      case "[object Array]":
        console.log(`${filepath}, ${parsedData.length}`);
        break;
      case "[object Object]":
        Object.keys(parsedData).forEach((key) => {
          console.log(`${filepath}, ${key.padEnd(6)}: ${parsedData[key].length}`);
        });
        break;
      default:
        break;
    }
  } catch (error) {
    console.error(error);
    throw error;
  }
};

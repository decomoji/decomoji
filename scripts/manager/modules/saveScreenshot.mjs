import fs from "fs/promises";

// 原因を調べられるように、今いるページのスクリーンショットを logs に残す
// logs ディレクトリは -l オプションの時しか作られないので、ここで作っておく
// 保存に失敗しても本来の処理を止めないよう、例外は投げずにパスか null を返す
export const saveScreenshot = async (page, name) => {
  const screenshotPath = `logs/_tmp_${name}_${Date.now()}.png`;
  try {
    await fs.mkdir("logs", { recursive: true });
    await page.screenshot({ path: screenshotPath, fullPage: true });
    return screenshotPath;
  } catch {
    return null;
  }
};

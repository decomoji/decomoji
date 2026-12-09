import fs from "fs/promises";
import { goToSignInPage } from "./goToSignInPage.mjs";
import { has2FAInput } from "./has2FAInput.mjs";
import { isSignInFailed } from "./isSignInFailed.mjs";
import { recursiveInputWorkspace } from "./recursiveInputWorkspace.mjs";
import { recursiveInputAccount } from "./recursiveInputAccount.mjs";
import { recursiveInput2FA } from "./recursiveInput2FA.mjs";

// 再帰処理から伝播したエラーを受け取り、ブラウザを閉じてから終了する
const exitWithError = async (browser, error) => {
  console.error(error);
  await browser.close();
  process.exit(1);
};

export const goToEmojiPage = async (browser, page, inputs) => {
  const TIME = inputs.time;

  TIME && console.time("[Login time]");
  // ログイン画面に遷移する（チームのカスタム絵文字管理画面へのリダイレクトパラメータ付き）
  const { notFound } = await goToSignInPage(page, inputs.workspace);

  // ワークスペースが存在しない場合は workspace を再入力させる
  if (notFound) {
    inputs = await recursiveInputWorkspace(page, inputs).catch((error) =>
      exitWithError(browser, error),
    );
  }

  // CAPTCHA が出ていたら諦めて終了する
  if (await page.$("#slack_captcha")) {
    console.error("[ERROR]Oops, you might judged a bot. Please wait and try again.");
    await browser.close();
    process.exit(1);
  }

  // ワークスペースは存在するのにログインフォームが見つからない場合、パスワードでログインできないので終了する
  if (!(await page.$("#signin_form"))) {
    await exitWithError(
      browser,
      `[ERROR]Could not find the password sign in form of ${inputs.workspace}. The workspace might be SSO only.`,
    );
  }

  // email とパスワードを入力してサインインする
  await page.type("#email", inputs.email);
  await page.type("#password", inputs.password);
  await Promise.all([
    // クリックする前に遷移の待ち受けを張る
    // 遷移しないままエラーが表示されることもあるので、待ち受けの失敗は下の状態チェックに委ねる
    page
      .waitForNavigation({
        waitUntil: ["load", "networkidle2"],
        timeout: 60000,
      })
      .catch(() => void 0),
    page.click("#signin_btn"),
  ]);

  // サインイン画面から進めていなかったら email と password を再入力させる
  if (await isSignInFailed(page)) {
    inputs = await recursiveInputAccount(browser, page, inputs).catch((error) =>
      exitWithError(browser, error),
    );
  }

  // 2FA入力欄があったら入力させる
  if (await has2FAInput(page)) {
    inputs = await recursiveInput2FA(browser, page, inputs).catch((error) =>
      exitWithError(browser, error),
    );
  }
  // ページ遷移とカスタム絵文字セクションが見つかるまで待つ
  // ログイン後に redir が効かず別のページに着地することがあるので、見つからなければ管理画面へ直接遷移し直す
  const emojiSection = await page
    .waitForSelector("#list_emoji_section", { timeout: 30000 })
    .catch(() => null);
  if (!emojiSection) {
    console.info(`Emoji page not found at ${page.url()}. Retrying...`);
    await page.goto(`https://${inputs.workspace}.slack.com/customize/emoji`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForSelector("#list_emoji_section", { timeout: 60000 }).catch(async () => {
      // 原因を調べられるように着地したページの URL とスクリーンショットを残して終了する
      // logs ディレクトリは -l オプションの時しか作られないので、ここで作っておく
      const screenshotPath = `logs/_tmp_emoji_page_not_found_${Date.now()}.png`;
      await fs.mkdir("logs", { recursive: true }).catch(() => void 0);
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => void 0);
      await exitWithError(
        browser,
        `[ERROR]Could not reach the custom emoji page. (url: ${page.url()}, screenshot: ${screenshotPath})`,
      );
    });
  }

  TIME && console.timeEnd("[Login time]");

  // workspace が変更されている可能性があるので返しておく
  return inputs;
};

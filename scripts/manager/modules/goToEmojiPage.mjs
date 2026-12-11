import { goToSignInPage } from "./goToSignInPage.mjs";
import { has2FAInput } from "./has2FAInput.mjs";
import { isSignInFailed } from "./isSignInFailed.mjs";
import { recursiveInputWorkspace } from "./recursiveInputWorkspace.mjs";
import { recursiveInputAccount } from "./recursiveInputAccount.mjs";
import { recursiveInput2FA } from "./recursiveInput2FA.mjs";
import { saveScreenshot } from "./saveScreenshot.mjs";

// 再帰処理から伝播したエラーを受け取り、ブラウザを閉じてから終了する
const exitWithError = async (browser, error) => {
  console.error(error);
  await browser.close();
  process.exit(1);
};

// カスタム絵文字管理画面へ直接遷移し、カスタム絵文字セクションが見つかったか否かを返す
const openEmojiPage = async (page, workspace, timeout) => {
  await page.goto(`https://${workspace}.slack.com/customize/emoji`, {
    waitUntil: "domcontentloaded",
  });
  return Boolean(await page.waitForSelector("#list_emoji_section", { timeout }).catch(() => null));
};

// 前のステップでログインした時の Cookie が残っていれば、それを使ってログインを省略する
// 更新モードなどで何度もログインし直すと 2FA の入力も毎回必要になり、2回目以降のログインで失敗することがあるため
// 省略できたか否かを返す
const reuseSession = async (browser, page, inputs) => {
  if (!inputs.cookies?.length) {
    return false;
  }
  try {
    await browser.setCookie(...inputs.cookies);
    // カスタム絵文字が多いワークスペースでは表示に時間がかかることがあるので、ログイン後と同じく長めに待つ
    // ここで見切るとログインし直すことになり、省略したい2回目のログインが発生してしまう
    if (await openEmojiPage(page, inputs.workspace, 60000)) {
      console.info("Reused the signed-in session.");
      return true;
    }
    // セッションが切れていたら、古い Cookie を消して普通にログインし直す
    console.info(`The signed-in session has expired at ${page.url()}. Signing in again...`);
    await browser.deleteCookie(...(await browser.cookies()));
  } catch (error) {
    // Cookie の復元に失敗しても処理は止めず、普通にログインし直す
    console.info(`Could not reuse the signed-in session. Signing in again... (${error.message})`);
    await browser
      .deleteCookie(...(await browser.cookies()))
      .catch(() => void 0);
  }
  return false;
};

export const goToEmojiPage = async (browser, page, inputs) => {
  const TIME = inputs.time;

  TIME && console.time("[Login time]");

  if (await reuseSession(browser, page, inputs)) {
    TIME && console.timeEnd("[Login time]");
    // 長時間の処理の途中で Cookie が更新されていることもあるので、次のステップ用に取り直す
    inputs.cookies = await browser.cookies().catch(() => inputs.cookies);
    return inputs;
  }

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
    // 遷移し直すと着地したページの状態が分からなくなるので、先にスクリーンショットを残しておく
    const beforeRetryPath = await saveScreenshot(page, "emoji_page_not_found_before_retry");
    console.info(
      `Emoji page not found at ${page.url()}. Retrying... (screenshot: ${beforeRetryPath})`,
    );
    if (!(await openEmojiPage(page, inputs.workspace, 60000))) {
      // 原因を調べられるように着地したページの URL とスクリーンショットを残して終了する
      const screenshotPath = await saveScreenshot(page, "emoji_page_not_found");
      await exitWithError(
        browser,
        `[ERROR]Could not reach the custom emoji page. (url: ${page.url()}, screenshot: ${screenshotPath})`,
      );
    }
  }

  TIME && console.timeEnd("[Login time]");

  // 次のステップでログインを省略できるように Cookie を保存しておく
  // 取れなくても次のステップで普通にログインするだけなので、処理は止めない
  inputs.cookies = await browser.cookies().catch(() => undefined);

  // workspace が変更されている可能性があるので返しておく
  return inputs;
};

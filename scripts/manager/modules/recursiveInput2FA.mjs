import inquirer from "inquirer";
import { isInputs } from "../../utilities/isInputs.mjs";
import { TWO_FACTOR_INPUT_SELECTOR, has2FAInput } from "./has2FAInput.mjs";
import { saveScreenshot } from "./saveScreenshot.mjs";

// サインイン画面（/sign_in...）から別のページに移るか、カスタム絵文字セクションが現れるまで待つ
// 2FA 画面はサインイン画面と同じ URL なので、URL が変わったことをもって認証できたと見なす
// 時間内に移らなければ false を返す
const waitForSignedIn = (page, timeout) =>
  page
    .waitForFunction(
      () =>
        !location.pathname.startsWith("/sign_in") ||
        Boolean(document.querySelector("#list_emoji_section")),
      { timeout },
    )
    .then(() => true)
    .catch(() => false);

// 2FAコードの入力欄（先頭の桁）を指すセレクタの候補
// 桁ごとに input が分かれている UI とそうでない UI の両方に備える
const TWO_FACTOR_INPUT_SELECTORS = [
  ".two_factor_input_item:first-child > input",
  '[name="2fa_code"]',
];

// 再入力を促す回数の上限
// 入力ミス以外の理由で認証できないとき、無限に聞き続けないようにする
const MAX_ATTEMPTS = 5;

// 2FA利用時の再帰処理
// エラーはtry-catchせず呼び出し元の .catch() に伝播させる
export const recursiveInput2FA = async (browser, page, inputs, attempt = 1) => {
  // 上限に達したら諦めて呼び出し元にエラーを伝播させる
  if (attempt > MAX_ATTEMPTS) {
    throw new Error(`[ERROR]Failed to verify the 2FA code. (tried ${MAX_ATTEMPTS} times)`);
  }

  // 前の入力を空にしておく
  // 桁ごとに input が分かれていることもあるので $$eval で全てクリアする
  await page.$$eval(TWO_FACTOR_INPUT_SELECTOR, (elements) =>
    elements.forEach((element) => (element.value = "")),
  );

  // 入力欄が無いのは想定外の画面にいるということなので、呼び出し元にエラーを伝播させる
  let $2fa = null;
  for (const selector of TWO_FACTOR_INPUT_SELECTORS) {
    $2fa = await page.$(selector);
    if ($2fa) {
      break;
    }
  }
  if (!$2fa) {
    throw new Error("[ERROR]Could not find the 2FA input. Slack might have changed the page.");
  }

  // 2FA試行
  const { twofactor_code } = await inquirer.prompt({
    type: "password",
    name: "twofactor_code",
    mask: "*",
    message: "2FA コードを入力してください:",
    validate: isInputs,
  });
  // 2FA 利用のフラグを立てる
  inputs.twofactor_code = true;
  // フォームに入力する（最終桁の入力で自動サブミットされることがある）
  await $2fa.type(twofactor_code);
  // 自動サブミットされなかった時のために、入力欄が操作できる状態のまま残っていれば Enter で送信する
  // 検証中は入力欄が無効化されたり消えたりするので、その場合は二重送信しないよう押さない
  if (!(await waitForSignedIn(page, 5000))) {
    const isIdle = await $2fa
      .evaluate((element) => element.isConnected && !element.disabled && element.value !== "")
      .catch(() => false);
    if (isIdle) {
      await $2fa.press("Enter").catch(() => void 0);
    }
  }
  // サインイン画面から別のページに移ったら2FA認証できたと見なして再帰処理を抜ける
  // 入力欄が消えただけでは、検証中の表示やエラー表示に切り替わっただけのことがあるので成功と見なさない
  // 通常は数秒で遷移するので、コード違いなどで遷移しない時に長く待たせないよう 30 秒で見切る
  if (await waitForSignedIn(page, 30000)) {
    console.info("2FA Verified!");
    return inputs;
  }
  // 入力欄が無いのにサインイン画面に留まっているのは想定外なので、スクリーンショットを残して呼び出し元にエラーを伝播させる
  if (!(await has2FAInput(page))) {
    const screenshotPath = await saveScreenshot(page, "2fa_not_verified");
    throw new Error(
      `[ERROR]Could not verify the 2FA code. (url: ${page.url()}, screenshot: ${screenshotPath})`,
    );
  }
  console.info("2FA コードを確認できませんでした。もう一度入力してください。");
  // 2FA認証できるまで何度でもトライ！
  // 認証できたら再帰の結果をそのまま返す
  return await recursiveInput2FA(browser, page, inputs, attempt + 1);
};

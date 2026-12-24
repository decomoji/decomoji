import { existsSync } from "fs";
import puppeteer from "puppeteer";
import { getConfigJson } from "./getConfigJson.mjs";
import { goToEmojiPage } from "./goToEmojiPage.mjs";
import { postEmojiAdd } from "./postEmojiAdd.mjs";
import { outputLogJson } from "../../utilities/outputLogJson.mjs";
import { outputResultJson } from "../../utilities/outputResultJson.mjs";

// 2FA 利用時、レート制限で同じデコモジを待って再試行する回数の上限
// Slack 側の問題で解除されないとき、無限に待ち続けないようにする
const MAX_RATELIMITED_RETRIES = 100;
// 処理中にページが使えなくなった時、絵文字管理画面を開き直して再開する回数の上限
// 開き直しても同じデコモジで失敗し続けるとき、無限に繰り返さないようにする
const MAX_REOPEN_RETRIES = 5;

export const uploader = async (inputs) => {
  const {
    configs: CONFIGS,
    debug: DEBUG,
    log: LOG,
    excludeExplicit: EXCLUDE_EXPLICIT,
    term: TERM,
    time: TIME,
  } = inputs;

  let i = 0; // 再帰でリストの続きから処理するためにインデックスを再帰関数の外に定義する
  let FAILED = false;
  let ratelimitedCount = 0; // 同じデコモジで連続してレート制限された回数
  let reopenCount = 0; // 同じデコモジで連続してページを開き直した回数
  const rawLocalDecomojiList = await getConfigJson({
    CONFIGS,
    TERM,
    KEYS: ["upload"],
    INVOKER: "uploder",
    LOG,
  });
  // バージョンごとに追加するとき、excludeExplicit=true なら explicit デコモジを取り除く
  const localDecomojiList =
    TERM === "version" && EXCLUDE_EXPLICIT
      ? rawLocalDecomojiList.filter(({ path }) => !RegExp("explicit").test(path))
      : rawLocalDecomojiList;
  const localDecomojiListLength = localDecomojiList.length;

  TERM === "version" &&
    LOG &&
    (await outputLogJson({
      data: localDecomojiList,
      invoker: "uploder",
      name: "filtered",
    }));

  const result = {
    error: [],
    error_name_taken: [],
    error_name_taken_i18n: [],
    file_not_found: [],
    ok: [],
  };
  const messages = {
    ok: "uploaded",
    error_name_taken: "skipped(already exists)",
    error_name_taken_i18n: "skipped(international emoji set already includes)",
    file_not_found: "skipped(file not found)",
  };

  // Without this entry the result log would show no error for a run that stopped here
  const recordError = (message) => {
    const { name } = localDecomojiList[i];
    result.error.push({ name, message });
  };

  // Every way out must pass through here, otherwise the results so far are lost
  const finish = async (inputs) => {
    if (FAILED) {
      console.error("[ERROR]Upload failed.");
    }
    console.info("Upload completed!");
    await outputResultJson({
      data: result,
      invoker: "uploder",
      name: "result",
    });
    // 入力し直したかもしれないので返す
    // 呼び出し元が後続の処理を続けるか判断できるように、失敗したか否かも返す
    return { ...inputs, failed: FAILED };
  };

  const _upload = async (inputs) => {
    let browser;
    let page;
    try {
      // puppeteer でブラウザを起動する
      browser = await puppeteer.launch({
        devtools: DEBUG,
      });
      // ページを追加する
      page = await browser.newPage();

      // カスタム絵文字管理画面へ遷移する
      inputs = await goToEmojiPage(browser, page, inputs);
    } catch (error) {
      // Do not retry: repeated logins may trigger a CAPTCHA or lock the account
      console.error(error);
      await browser?.close().catch(() => void 0);
      recordError(error.message);
      FAILED = true;
      process.exitCode = 1;
      return await finish(inputs);
    }

    // 再入力されているかもしれないので取り直す
    const { twofactor_code: TWOFACTOR_CODE, workspace: WORKSPACE } = inputs;
    let REOPEN = false; // ページが使えなくなり、開き直す必要があるか否か
    let lostMessage; // 開き直す原因になったエラー
    // Scoped to each browser session: a value left over from the previous one would bypass the reopen limit
    let RELOGIN = false;

    TIME && console.time("[Upload time]");
    while (i < localDecomojiListLength) {
      const { name, path } = localDecomojiList[i];
      // name か path が falsy の時は FAILED フラグを立ててループを抜ける
      if (!name || !path) {
        FAILED = true;
        break;
      }

      // 画像ファイルが無いとアップロードの通信自体が失敗して全体が止まるので、飛ばして次に進む
      // 古いバージョンの設定には、後にリネームされて存在しなくなったファイルが含まれている
      if (!existsSync(path)) {
        console.info(`${i + 1}/${localDecomojiListLength}: ${messages.file_not_found} ${name}`);
        result.file_not_found.push(name);
        i++;
        continue;
      }

      let res;
      try {
        res = await postEmojiAdd(page, WORKSPACE, name, path);
      } catch (error) {
        // 処理中に Slack 側でページが読み込み直されると、元のページが使えなくなって例外になる
        // プロセスごと落ちないように、絵文字管理画面を開き直して同じデコモジから再開する
        console.info(`${i + 1}/${localDecomojiListLength}: ${error.message} ${name}`);
        REOPEN = true;
        lostMessage = error.message;
        break;
      }

      // 通信自体が失敗した時も、ページが読み込み直されている途中のことがあるので開き直す
      if (res.fetchFailed) {
        console.info(`${i + 1}/${localDecomojiListLength}: ${res.error} ${name}`);
        REOPEN = true;
        lostMessage = res.error;
        break;
      }

      console.info(
        `${i + 1}/${localDecomojiListLength}: ${
          res.ok
            ? messages.ok
            : res.error === "error_name_taken" || res.error === "error_name_taken_i18n"
              ? messages[res.error]
              : res.error
        } ${name}`,
      );

      // ログファイルに結果を入れる
      res.ok
        ? result.ok.push(name)
        : res.error === "error_name_taken" || res.error === "error_name_taken_i18n"
          ? result[res.error].push(name)
          : res.error === "ratelimited" // ratelimited エラーの場合はログに残さない
            ? void 0
            : result.error.push({ name, message: res.error });

      // ratelimited エラーの場合
      if (res.error === "ratelimited") {
        // 2FA 利用しているならば 3秒待って同じ i でループを再開する
        if (TWOFACTOR_CODE) {
          ratelimitedCount++;
          if (ratelimitedCount > MAX_RATELIMITED_RETRIES) {
            console.error(`[ERROR]Still ratelimited after ${MAX_RATELIMITED_RETRIES} retries.`);
            FAILED = true;
            break;
          }
          console.info("Waiting...");
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        // 2FA 利用でなければ再ログインのためのフラグを立ててループを終了する
        RELOGIN = true;
        break;
      }

      // 特定のエラー以外は失敗フラグを立てる
      if (
        res.error &&
        res.error !== "error_name_taken" && // 登録済みのエラー
        res.error !== "error_name_taken_i18n" // i18n と競合するエラー
      ) {
        FAILED = true;
        break;
      }

      // インデックスを進める
      i++;
      ratelimitedCount = 0;
      reopenCount = 0;
      // ステータスをリセットする
      FAILED = false;
    }
    TIME && console.timeEnd("[Upload time]");

    // ページを開き直す場合、次のブラウザでログインを省略できるように最新の Cookie を取っておく
    // 原因を調べられるように、使えなくなった時に表示していたページの URL も取っておく
    let lostUrl;
    if (REOPEN) {
      lostUrl = page.url();
      inputs.cookies = await browser.cookies().catch(() => inputs.cookies);
    }

    // ブラウザを閉じる（デバッグモードで失敗した時は調査できるように開いたままにする）
    // ページが使えなくなった後はブラウザも落ちていることがあるので、閉じる時の失敗は無視する
    if (!(DEBUG && FAILED)) {
      await browser.close().catch(() => void 0);
    }

    // ページが使えなくなったなら、絵文字管理画面を開き直して同じデコモジから再開する
    if (REOPEN) {
      reopenCount++;
      if (reopenCount > MAX_REOPEN_RETRIES) {
        console.error(`[ERROR]The page was lost ${MAX_REOPEN_RETRIES} times in a row.`);
        recordError(lostMessage);
        FAILED = true;
      } else {
        TIME && console.timeLog("[Total time]");
        console.info(`The page was lost at ${lostUrl}. Reopening the emoji page...`);
        return await _upload(inputs);
      }
    }

    // ratelimited なら再帰する
    if (RELOGIN) {
      TIME && console.timeLog("[Total time]");
      console.info("Reconnecting...");
      // レート制限を解除するために新しいセッションでログインし直したいので、保存した Cookie は使わない
      return await _upload({ ...inputs, cookies: undefined });
    }

    return await finish(inputs);
  };

  // 処理対象のデコモジが存在しなければ、ブラウザを起動せずにスキップする
  if (localDecomojiListLength === 0) {
    console.info("No decomoji items. Skipped.");
    return inputs;
  }

  // 再帰処理をスタートする
  return await _upload(inputs);
};

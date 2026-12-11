import puppeteer from "puppeteer";
import { getConfigJson } from "./getConfigJson.mjs";
import { goToEmojiPage } from "./goToEmojiPage.mjs";
import { postEmojiAlias } from "./postEmojiAlias.mjs";
import { outputLogJson } from "../../utilities/outputLogJson.mjs";
import { outputResultJson } from "../../utilities/outputResultJson.mjs";

// 2FA 利用時、レート制限で同じデコモジを待って再試行する回数の上限
// Slack 側の問題で解除されないとき、無限に待ち続けないようにする
const MAX_RATELIMITED_RETRIES = 100;

export const pretender = async (inputs) => {
  const { configs: CONFIGS, debug: DEBUG, log: LOG, term: TERM, time: TIME } = inputs;

  let i = 0; // 再帰でリストの続きから処理するためにインデックスを再帰関数の外に定義する
  let FAILED = false;
  let RELOGIN = false;
  let ratelimitedCount = 0; // 同じデコモジで連続してレート制限された回数
  const localDecomojiList = await getConfigJson({
    CONFIGS,
    TERM,
    KEYS: ["rename"],
    INVOKER: "pretender",
    LOG,
  });
  const localDecomojiListLength = localDecomojiList.length;

  TERM === "version" &&
    LOG &&
    (await outputLogJson({
      data: localDecomojiList,
      invoker: "pretender",
      name: "list",
    }));

  const result = {
    error: [],
    error_invalid_alias: [],
    error_name_taken: [],
    error_name_taken_i18n: [],
    ok: [],
  };
  const messages = {
    ok: "registered",
    error_invalid_alias: "skipped(target no exists)",
    error_name_taken: "skipped(already exists)",
    error_name_taken_i18n: "skipped(international emoji set already includes)",
  };

  const _pretend = async (inputs) => {
    // puppeteer でブラウザを起動する
    const browser = await puppeteer.launch({
      devtools: DEBUG,
    });
    // ページを追加する
    const page = await browser.newPage();

    // カスタム絵文字管理画面へ遷移する
    inputs = await goToEmojiPage(browser, page, inputs);

    // 再入力されているかもしれないので取り直す
    const { twofactor_code: TWOFACTOR_CODE, workspace: WORKSPACE } = inputs;

    TIME && console.time("[Register time]");
    while (i < localDecomojiListLength) {
      const { name, alias_for } = localDecomojiList[i];
      // name か alias_for が falsy の時は FAILED フラグを立ててループを抜ける
      if (!name || !alias_for) {
        FAILED = true;
        break;
      }

      const res = await postEmojiAlias(page, WORKSPACE, name, alias_for);

      console.info(
        `${i + 1}/${localDecomojiListLength}: ${
          res.ok
            ? messages.ok
            : res.error === "error_name_taken" ||
                res.error === "error_name_taken_i18n" ||
                res.error === "error_invalid_alias"
              ? messages[res.error]
              : res.error
        } ${name} -> ${alias_for}`,
      );

      // ログファイルに結果を入れる
      res.ok
        ? result.ok.push(name)
        : res.error === "error_name_taken" ||
            res.error === "error_name_taken_i18n" ||
            res.error === "error_invalid_alias"
          ? result[res.error].push({ name, alias_for })
          : res.error === "ratelimited" // ratelimited エラーの場合はログに残さない
            ? void 0
            : result.error.push({ name, alias_for, message: res.error });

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
        res.error !== "error_name_taken_i18n" && // i18n と競合するエラー
        res.error !== "error_invalid_alias" // エイリアスを貼る先が見つからないエラー
      ) {
        FAILED = true;
        break;
      }

      // インデックスを進める
      i++;
      ratelimitedCount = 0;
      // ステータスをリセットする
      FAILED = false;
      RELOGIN = false;
    }
    TIME && console.timeEnd("[Register time]");

    // ブラウザを閉じる（デバッグモードで失敗した時は調査できるように開いたままにする）
    if (!(DEBUG && FAILED)) {
      await browser.close();
    }

    // ratelimited なら再帰する
    if (RELOGIN) {
      TIME && console.timeLog("[Total time]");
      console.info("Reconnecting...");
      // レート制限を解除するために新しいセッションでログインし直したいので、保存した Cookie は使わない
      return await _pretend({ ...inputs, cookies: undefined });
    }

    // 追加中に ratelimited にならなかった場合ここまで到達する
    if (FAILED) {
      console.error("[ERROR]Register failed.");
    }
    console.info("Register completed!");
    await outputResultJson({
      data: result,
      invoker: "pretender",
      name: "result",
    });
    // 入力し直したかもしれないので返す
    // 呼び出し元が後続の処理を続けるか判断できるように、失敗したか否かも返す
    return { ...inputs, failed: FAILED };
  };

  // 処理対象のデコモジが存在しなければ、ブラウザを起動せずにスキップする
  if (localDecomojiListLength === 0) {
    console.info("No decomoji items. Skipped.");
    return inputs;
  }

  // 再帰処理をスタートする
  return await _pretend(inputs);
};

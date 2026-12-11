import puppeteer from "puppeteer";
import { getConfigJson } from "./getConfigJson.mjs";
import { goToEmojiPage } from "./goToEmojiPage.mjs";
import { postEmojiRemove } from "./postEmojiRemove.mjs";
import { outputLogJson } from "../../utilities/outputLogJson.mjs";
import { outputResultJson } from "../../utilities/outputResultJson.mjs";

// 2FA 利用時、レート制限で同じデコモジを待って再試行する回数の上限
// Slack 側の問題で解除されないとき、無限に待ち続けないようにする
const MAX_RATELIMITED_RETRIES = 100;

export const remover = async (inputs) => {
  const {
    configs: CONFIGS,
    debug: DEBUG,
    log: LOG,
    term: TERM,
    time: TIME,
    updateMode: UPDATE,
  } = inputs;

  let i = 0; // 再帰でリストの続きから処理するためにインデックスを再帰関数の外に定義する
  let FAILED = false;
  let RELOGIN = false;
  let ratelimitedCount = 0; // 同じデコモジで連続してレート制限された回数
  const localDecomojiList = await getConfigJson({
    CONFIGS,
    TERM,
    KEYS: UPDATE ? ["fixed"] : ["fixed", "upload"],
    INVOKER: "remover",
    LOG,
  });
  const localDecomojiListLength = localDecomojiList.length;

  TERM === "version" &&
    LOG &&
    (await outputLogJson({
      data: localDecomojiList,
      invoker: "remover",
      name: "list",
    }));

  const result = {
    error: [],
    emoji_not_found: [],
    ok: [],
  };
  const messages = {
    ok: "removed",
    emoji_not_found: "skipped(emoji_not_found)",
  };

  const _remove = async (inputs) => {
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

    TIME && console.time("[Remove time]");
    while (i < localDecomojiListLength) {
      const { name } = localDecomojiList[i];
      // name が falsy の時は FAILED フラグを立ててループを抜ける
      if (!name) {
        FAILED = true;
        break;
      }

      const res = await postEmojiRemove(page, WORKSPACE, name);

      console.info(
        `${i + 1}/${localDecomojiListLength}: ${
          res.ok ? messages.ok : res.error === "emoji_not_found" ? messages[res.error] : res.error
        } ${name}`,
      );

      // ログファイルに結果を入れる
      res.ok
        ? result.ok.push(name)
        : res.error === "emoji_not_found"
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
        res.error !== "emoji_not_found" // 削除する対象が見つからないエラー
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
    TIME && console.timeEnd("[Remove time]");

    // ブラウザを閉じる（デバッグモードで失敗した時は調査できるように開いたままにする）
    if (!(DEBUG && FAILED)) {
      await browser.close();
    }

    // ratelimited なら再帰する
    if (RELOGIN) {
      TIME && console.timeLog("[Total time]");
      console.info("Reconnecting...");
      // レート制限を解除するために新しいセッションでログインし直したいので、保存した Cookie は使わない
      return await _remove({ ...inputs, cookies: undefined });
    }

    // 削除中に ratelimited にならなかった場合ここまで到達する
    if (FAILED) {
      console.error("[ERROR]Remove failed.");
    }
    console.info("Remove completed!");
    await outputResultJson({
      data: result,
      invoker: "remover",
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
  return await _remove(inputs);
};

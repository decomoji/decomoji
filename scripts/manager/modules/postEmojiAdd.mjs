export const postEmojiAdd = async (page, workspace, emojiName, emojiPath) => {
  const uploadFormId = "decomoji_upload_form";

  // 1度だけページにアップロード用の form 要素を挿入する
  if (!(await page.$(`#${uploadFormId}`))) {
    const inserted = await page.evaluate(async (uploadFormId) => {
      // boot_data が無いページだと例外で落ちるので、取れなかったら呼び出し元に失敗を返す
      const token = window.boot_data?.api_token;
      if (!token) {
        return false;
      }
      const form = document.createElement("form");
      form.id = uploadFormId;
      form.innerHTML = `
      <input type="hidden" id="decomoji_name_input" name="name">
      <input type="hidden" id="decomoji_token_input" name="token" value="${token}">
      <input type="hidden" id="decomoji_mode_input" name="mode" value="data">
      <input type="file" id="decomoji_file_input" name="image">
    `;
      document.body.append(form);
      return true;
    }, uploadFormId);
    if (!inserted) {
      // ページが読み込み直されている途中などで取れないことがあるので、開き直せるように印を付ける
      return { ok: false, error: "Could not find the API token on the page.", fetchFailed: true };
    }
  }

  // 画像ファイルをinput[type=file]にセットする
  const fileInputHandle = await page.$("#decomoji_file_input");
  await fileInputHandle.uploadFile(emojiPath);

  // 埋め込んだ情報をもとにAPIにアクセスする
  const result = await page.evaluate(
    async (workspace, uploadFormId, emojiName) => {
      const formData = new FormData(document.querySelector(`#${uploadFormId}`));
      formData.append("name", emojiName);
      try {
        const response = await fetch(`https://${workspace}.slack.com/api/emoji.add`, {
          method: "POST",
          mode: "cors",
          credentials: "include",
          body: formData,
        });
        return await response.json();
      } catch (error) {
        // Error オブジェクトは evaluate の戻り値にするとシリアライズされて {} になるので、文字列にして返す
        // Slack の API が返すエラーと区別できるように、通信自体の失敗には印を付ける
        return { ok: false, error: String(error), fetchFailed: true };
      }
    },
    workspace,
    uploadFormId,
    emojiName,
  );

  return result;
};

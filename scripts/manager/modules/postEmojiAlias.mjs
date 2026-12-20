export const postEmojiAlias = async (page, workspace, emojiName, aliasFor) => {
  // 埋め込んだ情報をもとにAPIにアクセスする
  const result = await page.evaluate(
    async (workspace, emojiName, aliasFor) => {
      const formData = new FormData();
      formData.append("mode", "alias");
      formData.append("name", emojiName);
      formData.append("alias_for", aliasFor);
      formData.append("token", window.boot_data.api_token);
      try {
        const response = await fetch(`https://${workspace}.slack.com/api/emoji.add`, {
          method: "POST",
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
    emojiName,
    aliasFor,
  );

  return result;
};

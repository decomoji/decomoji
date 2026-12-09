// 2FAコードの入力欄を指すセレクタ
// 1つの input の UI と、桁ごとに input が分かれている UI の両方に備える
export const TWO_FACTOR_INPUT_SELECTOR = '[name="2fa_code"], .two_factor_input_item > input';

// 2FAコードの入力欄が画面にあるか否か
export const has2FAInput = async (page) => Boolean(await page.$(TWO_FACTOR_INPUT_SELECTOR));

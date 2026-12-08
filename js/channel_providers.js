/* channel_providers.js —— Akari Designer Series · External channel application ids
 * ====================================================================
 * The external channels (Google / Discord / X / QQ / WeChat) sign in with the
 * standard OAuth 2.0 + PKCE flow. That flow needs an application id (and, for
 * some providers, a client secret) registered at the provider itself, and no
 * software can invent one — so they live here, in this one small file.
 *
 * Fill in the ids of the copy you deploy and every channel starts working
 * immediately; while a channel has an empty `client_id`, the programme says so
 * honestly (the 「Sign in with …」 button explains that the application id has
 * not been registered yet) instead of pretending to log in.
 *
 * Nothing else has to be changed: js/accounts.js reads this object. The
 * redirect URI to register at each provider is the address of the page that
 * loads this file (that is, the page the user is on), e.g.
 *     https://example.github.io/akari/index.html
 * because the provider sends the browser back to exactly that page.
 *
 * Leave a line empty when the channel is not offered in this copy.
 */
window.AKARI_PROVIDERS = {
    // Google: https://console.cloud.google.com/apis/credentials → OAuth client ID (Web application)
    google: { client_id: "" },
    // Discord: https://discord.com/developers/applications → OAuth2 → Client ID
    discord: { client_id: "" },
    // X (Twitter): https://developer.x.com/en/portal/dashboard → OAuth 2.0 Client ID (Public client)
    x: { client_id: "" },
    // QQ: https://connect.qq.com/ → 应用管理 → APP ID
    qq: { client_id: "" },
    // WeChat: https://open.weixin.qq.com/ → 网站应用 → AppID
    wechat: { client_id: "" },
    // E-mail: no OAuth application is used; keep this line empty (it is listed
    // in the reference as an offered channel, but it has no login endpoint).
    email: { client_id: "" },
};

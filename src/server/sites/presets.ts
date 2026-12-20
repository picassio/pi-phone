/**
 * Packs pi-phone knows (PP-670), for `site_pack_save preset`: a site's own facts as data, saved on the owner's card
 * like any other pack. None is added by itself, and none holds where its browser runs (the owner's settings).
 *
 * bilibili.com (measured 2026-12-20): its JSON API on api.bilibili.com answers `{code, message, data}`, code 0 when ok,
 * -101 signed out, -352 and -412 when its bot check refuses; `nav` says whether the profile is signed in
 * (`data.isLogin`) and gives the WBI keys some endpoints are signed with; the web sign-in's QR code comes from passport
 * (generate, then poll: 86101 not scanned, 86090 scanned not confirmed, 86038 expired, 0 signed in, which sets the
 * cookies).
 */
import type { SitePack } from "./types.ts";

export const BILIBILI: SitePack = {
    id: "bilibili",
    name: "Bilibili",
    origins: ["bilibili.com"],
    home: "https://www.bilibili.com/",
    signIn: {
        page: "https://passport.bilibili.com/login",
        qr: {
            generate: "https://passport.bilibili.com/x/passport-login/web/qrcode/generate",
            link: "data.url",
            key: "data.qrcode_key",
            poll: "https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key={key}",
            status: "data.code",
            done: [0],
            waiting: [86101, 86090],
            message: "data.message",
            seconds: 180,
        },
    },
    signedIn: { url: "https://api.bilibili.com/x/web-interface/nav", path: "data.isLogin", equals: true },
    answer: { code: "code", message: "message", ok: [0], signedOut: [-101] },
    signers: ["bilibili-wbi"],
    terms: "Bilibili's terms forbid scraping and automated access that burdens the site; read-only tools at a low rate, on your own account, are your choice.",
};

export const PRESETS: ReadonlyMap<string, SitePack> = new Map([[BILIBILI.id, BILIBILI]]);

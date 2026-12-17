const mockRules = [
    {
        id: "r1",
        keyword: "hi",
        match_type: "EXACT",
        trigger_type: "PRIVATE",
        response: "Hello! Welcome to Finkuby.",
        media_url: null,
        media_type: null,
    },
    {
        id: "r2",
        keyword: "loan",
        match_type: "CONTAINS",
        trigger_type: "PRIVATE",
        response: "Personal Loan details here.",
        media_url: null,
        media_type: null,
    },
];

const mockQueryChain: any = {
    where: jest.fn(() => mockQueryChain),
    orderBy: jest.fn(() => mockQueryChain),
    select: jest.fn(async () => mockRules),
};
const mockConnection: any = jest.fn(() => mockQueryChain);

jest.mock("../src/utils/dbUtil", () => ({ __esModule: true, default: mockConnection }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock("../src/whatsapp/baileys", () => require("./support/baileysMock"));
jest.mock("../src/whatsapp/sessions", () => ({
    getSettings: jest.fn(async () => ({
        session_id: "s1",
        welcome_message: "Welcome!",
        auto_reply_enabled: true,
        auto_reply_mode: "ALL",
        auto_reply_jids: [],
        throttle_enabled: false,
        throttle_limit: 5,
        throttle_window_seconds: 1,
        throttle_delay_min_ms: 0,
        throttle_delay_max_ms: 0,
        auto_read: false,
        always_online: false,
    })),
}));
jest.mock("../src/whatsapp/optOuts", () => ({
    isOptedOut: jest.fn(async () => false),
    recordOptOut: jest.fn(async () => true),
}));
jest.mock("../src/whatsapp/sender", () => ({
    send: jest.fn(async () => undefined),
}));
jest.mock("../src/whatsapp/webhooks", () => ({
    hooksFor: jest.fn(async () => [{ url: "http://fin_rm_inbox:5110/api/inbox/webhook/whatsapp", secret: "sec" }]),
    signatureOf: jest.fn(() => "sig"),
    dispatch: jest.fn(),
}));
jest.mock("../src/helpers/safeFetch", () => ({
    safeFetchBuffer: jest.fn(),
    safePostJson: jest.fn(),
    checkUrl: jest.fn(),
    isPrivateOrReservedIp: jest.fn(),
}));

import { classifyMessage } from "../src/helpers/messageParse";
import { invalidateAutoReplies, onIncoming } from "../src/whatsapp/automations";
import { safePostJson } from "../src/helpers/safeFetch";
import { isOptedOut } from "../src/whatsapp/optOuts";
import { send } from "../src/whatsapp/sender";

const baseCtx = (text: string, chatIsNew: boolean) => ({
    session: { id: "s1", session_key: "finkuby-leads" },
    sock: { readMessages: jest.fn(async () => undefined) } as any,
    message: { key: { id: "K1" } } as any,
    chatJid: "919876543210@s.whatsapp.net",
    senderJid: "919876543210@s.whatsapp.net",
    content: (classifyMessage({ conversation: text }) as { kind: "content"; content: any }).content,
    chatIsNew,
});

describe("onIncoming auto_reply_once_only policy", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        invalidateAutoReplies("s1");
        (isOptedOut as jest.Mock).mockResolvedValue(false);
    });

    it("onceOnly=true sends on new chat once and skips repeat messages / existing contacts", async () => {
        (safePostJson as jest.Mock).mockResolvedValueOnce({
            status: 200,
            body: JSON.stringify({
                data: { auto_reply_once_only: true, should_skip_auto_reply: false },
            }),
        });
        await onIncoming(baseCtx("hi", true));
        expect(send).toHaveBeenCalledTimes(2); // welcome + matching rule

        jest.clearAllMocks();
        (safePostJson as jest.Mock).mockResolvedValueOnce({
            status: 200,
            body: JSON.stringify({
                data: { auto_reply_once_only: true, should_skip_auto_reply: true },
            }),
        });
        await onIncoming(baseCtx("loan", false));
        expect(send).not.toHaveBeenCalled();

        // Even if classify allows (race before inbox row created), !chatIsNew blocks repeat rule when onceOnly=true
        (safePostJson as jest.Mock).mockResolvedValueOnce({
            status: 200,
            body: JSON.stringify({
                data: { auto_reply_once_only: true, should_skip_auto_reply: false },
            }),
        });
        await onIncoming(baseCtx("loan", false));
        expect(send).not.toHaveBeenCalled();
    });

    it("onceOnly=false sends matching auto-replies (including greetings) anytime for existing users", async () => {
        (safePostJson as jest.Mock).mockResolvedValue({
            status: 200,
            body: JSON.stringify({
                data: { auto_reply_once_only: false, should_skip_auto_reply: false },
            }),
        });

        await onIncoming(baseCtx("hi", false));
        expect(send).toHaveBeenCalledWith(
            expect.objectContaining({ id: "s1" }),
            "919876543210@s.whatsapp.net",
            { kind: "text", text: "Hello! Welcome to Finkuby." },
            { quoted: { key: { id: "K1" } } }
        );

        jest.clearAllMocks();
        await onIncoming(baseCtx("need a loan", false));
        expect(send).toHaveBeenCalledWith(
            expect.objectContaining({ id: "s1" }),
            "919876543210@s.whatsapp.net",
            { kind: "text", text: "Personal Loan details here." },
            { quoted: { key: { id: "K1" } } }
        );
    });

    it("still respects STOP opt-out even when onceOnly=false", async () => {
        (isOptedOut as jest.Mock).mockResolvedValue(true);
        (safePostJson as jest.Mock).mockResolvedValue({
            status: 200,
            body: JSON.stringify({
                data: { auto_reply_once_only: false, should_skip_auto_reply: false },
            }),
        });

        await onIncoming(baseCtx("hi", false));
        expect(send).not.toHaveBeenCalled();
    });
});

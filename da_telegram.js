const fs = require("fs");
const path = require("path");
const { Telegraf, Input } = require("telegraf");
const { renderDonationCard } = require("./donation-card");

const DEDUP_MS = 15 * 60 * 1000;
const SEND_RETRY_DELAY_MS = 2000;
const QUICK_RECONNECT_ATTEMPTS = 5;
const OUTAGE_RETRY_MS = 30 * 60 * 1000;
const STATUS_TIME_ZONE = "Asia/Yekaterinburg";
const DONATION_ALERTS_URL = "https://www.donationalerts.com";
const PLACEHOLDERS = new Set([
    "токен от BotFather",
    "токен из ссылки виджета DonationAlerts, параметр token",
]);

function loadConfig(configPath) {
    if (!fs.existsSync(configPath)) {
        throw new Error(
            "Нет config.json. Скопируйте config.example.json и заполните telegramToken, daToken и channel."
        );
    }

    let config;
    try {
        config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    } catch (err) {
        throw new Error(`config.json не читается: ${err.message}`);
    }

    if (config == null || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("config.json должен быть объектом с полями telegramToken, daToken и channel.");
    }

    return {
        telegramToken: requiredSecret(config.telegramToken, "telegramToken"),
        daToken: requiredSecret(config.daToken, "daToken"),
        channel: requiredChannel(config.channel),
        logo: resolveLogo(config.logo, path.dirname(configPath)),
    };
}

function optionalLogo(value) {
    if (value == null || value === "") return null;
    if (typeof value !== "string" || !value.trim()) {
        throw new Error("В config.json поле logo должно быть путём к файлу картинки.");
    }
    return value.trim();
}

function resolveLogo(value, baseDir) {
    const logo = optionalLogo(value);
    const raw = logo || path.join("assets", "bykhokhrin-logo.png");
    const resolved = path.resolve(baseDir, raw);
    if (!fs.existsSync(resolved)) {
        throw new Error(`Не найден файл логотипа: ${raw}`);
    }
    return resolved;
}

function requiredSecret(value, key) {
    if (typeof value !== "string" || !value.trim() || PLACEHOLDERS.has(value.trim())) {
        throw new Error(`В config.json нужно заполнить ${key}.`);
    }
    return value.trim();
}

function requiredChannel(value) {
    const channel = typeof value === "number" && Number.isSafeInteger(value)
        ? String(value)
        : typeof value === "string"
            ? value.trim()
            : "";
    if (!/^-?\d+$/.test(channel)) {
        throw new Error("В config.json поле channel должно быть числовым id чата. Его присылает команда /id.");
    }
    return channel;
}

function createDedup(ttlMs) {
    const seen = new Map();

    function prune(now) {
        for (const [key, at] of seen) {
            if (now - at >= ttlMs) seen.delete(key);
        }
    }

    return {
        isDuplicate(id, now = Date.now()) {
            const at = seen.get(String(id));
            if (at == null) return false;
            if (now - at >= ttlMs) {
                seen.delete(String(id));
                return false;
            }
            return true;
        },
        remember(id, now = Date.now()) {
            prune(now);
            seen.set(String(id), now);
        },
        forget(id) {
            seen.delete(String(id));
        },
    };
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function donationUsername(event) {
    if (event.username == null || String(event.username).trim() === "") return "Аноним";
    return String(event.username);
}

function formatDonationTime(event) {
    const raw = [event.date_paid, event.created_at, event.date_created].find(
        (value) => value != null && String(value).trim() !== ""
    );
    if (raw == null) return null;
    const match = String(raw).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (!match) return String(raw).trim();
    const [, year, month, day, hour, minute] = match;
    const utc = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)));
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: STATUS_TIME_ZONE,
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(utc);
    const pick = (type) => parts.find((part) => part.type === type).value;
    return `${pick("day")}.${pick("month")}.${pick("year")}, ${pick("hour")}:${pick("minute")}`;
}

function donationAmount(event) {
    const currency = event.currency === "RUB" ? "₽" : String(event.currency ?? "").trim();
    const amount = String(event.amount_formatted ?? event.amount ?? "").trim();
    return [amount, currency].filter(Boolean).join(" ");
}

function formatDonationCaption(event) {
    return `💸 ${donationAmount(event)} · ${donationUsername(event)}`.replace(/\s+/g, " ").trim().slice(0, 1024);
}

function formatDonationMessage(event) {
    const lines = [
        "💸 <b>Новый донат</b>",
        `Имя: <b>${escapeHtml(donationUsername(event))}</b>`,
        `Сумма: <b>${escapeHtml(donationAmount(event))}</b>`,
    ];
    const time = formatDonationTime(event);
    if (time) lines.push(`Время: <b>${escapeHtml(time)}</b>`);
    if (event.message && String(event.message).trim()) {
        lines.push(`Сообщение: ${escapeHtml(event.message)}`);
    }
    return lines.join("\n");
}

function isDonationAlert(event) {
    return event.alert_type === "1" || event.alert_type === 1;
}

function errorText(err) {
    if (err == null) return "unknown";
    if (typeof err === "string") return err;
    if (typeof err.message === "string" && err.message) return err.message;
    if (typeof err.description === "string" && err.description) return err.description;
    if (err.description && typeof err.description.message === "string") return err.description.message;
    return String(err);
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function donationAlertsButton() {
    return {
        reply_markup: {
            inline_keyboard: [[{ text: "DonationAlerts", url: DONATION_ALERTS_URL }]],
        },
    };
}

function donationAlertsKeyboard() {
    return {
        reply_markup: {
            keyboard: [[{ text: "DonationAlerts" }]],
            resize_keyboard: true,
        },
    };
}

function formatStatusTime(date) {
    return new Intl.DateTimeFormat("ru-RU", {
        timeZone: STATUS_TIME_ZONE,
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    }).format(date);
}

function main() {
    let config;
    try {
        config = loadConfig(path.join(__dirname, "config.json"));
    } catch (err) {
        console.error(err.message);
        process.exit(1);
    }

    const { telegramToken, daToken, channel, logo } = config;
    const dedup = createDedup(DEDUP_MS);
    const bot = new Telegraf(telegramToken);
    let socketConnected = false;
    let lastDonationAt = null;
    let stopping = false;

    bot.command("id", (ctx) => {
        const id = ctx.from?.id ?? ctx.chat?.id;
        return ctx.reply(`Ваш id: <code>${escapeHtml(id)}</code>`, { parse_mode: "HTML" });
    });

    bot.command("status", (ctx) => {
        if (String(ctx.chat?.id) !== channel) return;
        const socketLine = socketConnected
            ? "DonationAlerts на связи"
            : "Нет соединения с DonationAlerts";
        const donationLine = lastDonationAt ? formatStatusTime(lastDonationAt) : "ещё не было";
        return ctx.reply(`${socketLine}\nПоследний донат: ${donationLine}`, donationAlertsKeyboard());
    });

    bot.hears(["DonationAlerts", "Баланс"], async (ctx) => {
        if (String(ctx.chat?.id) !== channel) return;
        if (ctx.message?.text === "Баланс") {
            await ctx.reply("Кнопка обновлена.", donationAlertsKeyboard());
        }
        return ctx.reply("Сайт DonationAlerts:", donationAlertsButton());
    });

    const socket = require("socket.io-client").connect("wss://socket11.donationalerts.com:443", {
        transports: ["websocket"],
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        reconnectionAttempts: QUICK_RECONNECT_ATTEMPTS,
    });

    async function sendPhoto(buffer, caption) {
        try {
            await bot.telegram.sendPhoto(channel, Input.fromBuffer(buffer, "donation.png"), {
                caption,
            });
            return true;
        } catch (err) {
            console.error(`Telegram send error: ${errorText(err)}`);
            return false;
        }
    }

    async function sendDonation(event, text) {
        try {
            const image = await renderDonationCard({
                amount: donationAmount(event),
                name: donationUsername(event),
                message: event.message,
                time: formatDonationTime(event),
                logo,
            });
            if (await sendPhoto(image, formatDonationCaption(event))) return true;
        } catch (err) {
            console.error(`Donation card error: ${errorText(err)}`);
        }
        return sendTelegram(text);
    }

    async function sendTelegram(text) {
        try {
            await bot.telegram.sendMessage(channel, text, {
                parse_mode: "HTML",
            });
            return true;
        } catch (err) {
            console.error(`Telegram send error: ${errorText(err)}`);
        }

        await delay(SEND_RETRY_DELAY_MS);
        if (stopping) return false;

        try {
            await bot.telegram.sendMessage(channel, text, {
                parse_mode: "HTML",
            });
            return true;
        } catch (err) {
            console.error(`Telegram send error: ${errorText(err)}`);
            return false;
        }
    }

    let outageNotified = false;
    let outageRetryTimer = null;

    function notifyOwner(text) {
        bot.telegram.sendMessage(channel, text).catch((err) => {
            console.error(`Telegram outage notice error: ${errorText(err)}`);
        });
    }

    function clearOutageRetry() {
        if (!outageRetryTimer) return;
        clearInterval(outageRetryTimer);
        outageRetryTimer = null;
    }

    function scheduleOutageRetry() {
        if (outageRetryTimer || stopping) return;
        outageRetryTimer = setInterval(() => {
            if (stopping || socketConnected) return;
            console.log("Donation Alerts retry in 30 minutes elapsed");
            socket.connect();
        }, OUTAGE_RETRY_MS);
    }

    socket.on("connect", () => {
        socketConnected = true;
        clearOutageRetry();
        console.log("Connected to Donation Alerts");
        if (outageNotified) {
            outageNotified = false;
            notifyOwner("DonationAlerts снова на связи.");
        }
        socket.emit("add-user", {
            token: daToken,
            type: "minor",
        });
    });

    socket.on("connect_error", (err) => {
        socketConnected = false;
        if (stopping) return;
        console.error(`Donation Alerts connection error: ${errorText(err)}`);
    });

    socket.on("disconnect", (reason) => {
        socketConnected = false;
        if (stopping) return;
        console.log(`Donation Alerts disconnected: ${reason || "unknown"}`);
    });

    socket.on("reconnect", (attempt) => {
        console.log(`Donation Alerts reconnected (attempt ${attempt})`);
    });

    socket.on("reconnect_failed", () => {
        if (stopping) return;
        console.error("Donation Alerts reconnect failed");
        scheduleOutageRetry();
        if (outageNotified) return;
        outageNotified = true;
        notifyOwner("Нет соединения с DonationAlerts. Следующая попытка через 30 минут.");
    });

    socket.on("donation", (msg) => {
        let event;
        try {
            event = JSON.parse(msg);
        } catch (err) {
            console.error(`Donation parse error: ${errorText(err)}`);
            return;
        }

        if (!isDonationAlert(event) || event.id == null || dedup.isDuplicate(event.id)) return;

        dedup.remember(event.id);
        const text = formatDonationMessage(event);
        console.log(text.replace(/<[^>]+>/g, ""));
        lastDonationAt = new Date();
        sendDonation(event, text).then((sent) => {
            if (!sent) dedup.forget(event.id);
        }).catch((err) => {
            console.error(`Telegram send error: ${errorText(err)}`);
            dedup.forget(event.id);
        });
    });

    function shutdown(signal) {
        if (stopping) return;
        stopping = true;
        clearOutageRetry();
        console.log(`Stopping (${signal})`);
        socket.close();
        try {
            bot.stop(signal);
        } catch (err) {
            process.exit(0);
        }
    }

    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));

    bot.launch({ dropPendingUpdates: true }, () => {
        const username = bot.botInfo && bot.botInfo.username;
        console.log(username ? `Telegram bot started (@${username})` : "Telegram bot started");
        bot.telegram.setMyCommands([
            { command: "id", description: "Узнать свой id" },
            { command: "status", description: "Состояние DonationAlerts" },
        ]).catch((err) => {
            console.error(`Telegram commands error: ${errorText(err)}`);
        });
    }).catch((err) => {
        if (stopping) return;
        console.error(`Telegram start error: ${errorText(err)}`);
        process.exit(1);
    });
}

if (require.main === module) {
    main();
}

module.exports = {
    DEDUP_MS,
    loadConfig,
    createDedup,
    formatDonationMessage,
    formatDonationTime,
    isDonationAlert,
};

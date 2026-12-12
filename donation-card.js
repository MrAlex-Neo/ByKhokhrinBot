const path = require("path");
const { createCanvas, GlobalFonts, loadImage } = require("@napi-rs/canvas");

const MIN_WIDTH = 680;
const MAX_WIDTH = 1080;
const PADDING_X = 64;
const PADDING_BOTTOM = 52;
const LOGO_TOP = 30;
const LOGO_RIGHT = 36;
const LOGO_HEIGHT = 46;
const AMOUNT_GAP = 24;
const NAME_SIZE = 34;
const MESSAGE_SIZE = 32;
const TIME_SIZE = 20;
const MAX_NAME_LINES = 2;
const MAX_MESSAGE_LINES = 6;
const LOGO_PATH = path.join(__dirname, "assets", "bykhokhrin-logo.png");

const COLOR = {
    background: "#F3EBDD",
    text: "#241C16",
    rule: "#8E3D45",
    message: "#3A3028",
    time: "#8C7B6C",
};

let fontsReady = false;
let preparedLogo = null;
let preparedLogoPath = null;

function backdropStrength(red, green, blue) {
    if (red + green + blue < 300) return 0;
    const warmth = red - blue;
    if (warmth < 10 || red < 175 || green < 150) return 0;
    return Math.min(1, (warmth - 10) / 26);
}

function imageHasTransparency(data) {
    for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 250) return true;
    }
    return false;
}

async function getLogo(logoPath = LOGO_PATH) {
    if (preparedLogo && preparedLogoPath === logoPath) return preparedLogo;
    const image = await loadImage(logoPath);
    const source = createCanvas(image.width, image.height);
    const sourceCtx = source.getContext("2d");
    sourceCtx.drawImage(image, 0, 0);
    const pixels = sourceCtx.getImageData(0, 0, image.width, image.height);
    const data = pixels.data;
    const keepBackdrop = imageHasTransparency(data);
    let minX = image.width;
    let minY = image.height;
    let maxX = 0;
    let maxY = 0;
    for (let i = 0; i < data.length; i += 4) {
        if (!keepBackdrop) {
            const strength = backdropStrength(data[i], data[i + 1], data[i + 2]);
            data[i + 3] = Math.round(data[i + 3] * (1 - strength));
        }
        if (data[i + 3] < 16) continue;
        const pixel = i / 4;
        const x = pixel % image.width;
        const y = Math.floor(pixel / image.width);
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
    }
    if (maxX < minX || maxY < minY) {
        throw new Error("В файле логотипа не осталось видимых пикселей. Нужен знак на прозрачном или светлом фоне.");
    }
    sourceCtx.putImageData(pixels, 0, 0);
    const width = Math.max(1, maxX - minX + 1);
    const height = Math.max(1, maxY - minY + 1);
    const trimmed = createCanvas(width, height);
    trimmed.getContext("2d").drawImage(source, minX, minY, width, height, 0, 0, width, height);
    preparedLogo = trimmed;
    preparedLogoPath = logoPath;
    return trimmed;
}

function ensureFonts() {
    if (fontsReady) return;
    const dir = path.join(__dirname, "fonts");
    for (const file of ["Inter-Regular.ttf", "Inter-Medium.ttf", "Inter-SemiBold.ttf", "Inter-Bold.ttf"]) {
        GlobalFonts.registerFromPath(path.join(dir, file), "Inter");
    }
    GlobalFonts.registerFromPath(path.join(dir, "PTSerif-Regular.ttf"), "Card Serif");
    GlobalFonts.registerFromPath(path.join(dir, "PTSerif-Italic.ttf"), "Card Serif Italic");
    fontsReady = true;
}

function cleanText(value) {
    return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
}

function wrapText(ctx, text, maxWidth) {
    const lines = [];
    for (const paragraph of cleanText(text).split("\n")) {
        const words = paragraph.split(/\s+/).filter(Boolean);
        if (!words.length) continue;
        let line = "";
        for (const word of words) {
            if (!line) {
                line = splitLongWord(ctx, word, maxWidth, lines);
                continue;
            }
            const trial = `${line} ${word}`;
            if (ctx.measureText(trial).width <= maxWidth) {
                line = trial;
            } else {
                lines.push(line);
                line = splitLongWord(ctx, word, maxWidth, lines);
            }
        }
        if (line) lines.push(line);
    }
    return lines;
}

function splitLongWord(ctx, word, maxWidth, lines) {
    if (ctx.measureText(word).width <= maxWidth) return word;
    let chunk = "";
    for (const char of word) {
        const trial = chunk + char;
        if (chunk && ctx.measureText(trial).width > maxWidth) {
            lines.push(chunk);
            chunk = char;
        } else {
            chunk = trial;
        }
    }
    return chunk;
}

function limitLines(ctx, lines, maxLines, maxWidth) {
    if (lines.length <= maxLines) return lines;
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 0 && ctx.measureText(`${last}…`).width > maxWidth) {
        last = last.slice(0, -1);
    }
    kept[maxLines - 1] = `${last.trimEnd()}…`;
    return kept;
}

function fitSize(ctx, text, weight, start, min, maxWidth) {
    let size = start;
    while (size > min) {
        ctx.font = `${weight} ${size}px Inter`;
        if (ctx.measureText(text).width <= maxWidth) return size;
        size -= 4;
    }
    ctx.font = `${weight} ${min}px Inter`;
    return min;
}

function inkHeight(metrics, size) {
    const ascent = metrics.actualBoundingBoxAscent || size * 0.8;
    const descent = metrics.actualBoundingBoxDescent || size * 0.2;
    return { ascent, descent, height: ascent + descent };
}

function quoteLines(ctx, message, maxWidth) {
    const text = cleanText(message).replace(/^«\s*/, "").replace(/\s*»$/, "");
    if (!text) return { lines: [], hang: 0 };
    ctx.font = `400 ${MESSAGE_SIZE}px "Card Serif Italic"`;
    const hang = ctx.measureText("«").width;
    const closeWidth = ctx.measureText("»").width;
    const innerWidth = Math.max(40, maxWidth - hang - closeWidth);
    const lines = limitLines(ctx, wrapText(ctx, text, innerWidth), MAX_MESSAGE_LINES, innerWidth);
    if (!lines.length) return { lines: [], hang: 0 };
    lines[0] = `«${lines[0]}`;
    lines[lines.length - 1] = `${lines[lines.length - 1]}»`;
    return { lines, hang };
}

function paintPaper(ctx, width, height) {
    ctx.fillStyle = COLOR.background;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.globalAlpha = 0.07;
    let seed = 11;
    for (let i = 0; i < 1800; i++) {
        seed = (seed * 16807) % 2147483647;
        const x = (seed % 10000) / 10000 * width;
        seed = (seed * 16807) % 2147483647;
        const y = (seed % 10000) / 10000 * height;
        const tone = 30 + (seed % 190);
        ctx.fillStyle = `rgb(${tone},${Math.max(0, tone - 8)},${Math.max(0, tone - 16)})`;
        ctx.fillRect(x, y, 1.4, 1.4);
    }
    ctx.restore();
    const wash = ctx.createLinearGradient(0, 0, 0, 70);
    wash.addColorStop(0, "rgba(90, 60, 30, 0.05)");
    wash.addColorStop(1, "rgba(90, 60, 30, 0)");
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, 70);
    const vignette = ctx.createRadialGradient(width * 0.5, height * 0.45, width * 0.15, width * 0.5, height * 0.5, width * 0.78);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(1, "rgba(90, 55, 30, 0.07)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
}

async function renderDonationCard({ amount, name, message, time, logo: logoPath }) {
    ensureFonts();
    const logo = await getLogo(logoPath || LOGO_PATH);
    const logoWidth = Math.round(LOGO_HEIGHT * (logo.width / logo.height));
    const probe = createCanvas(32, 32).getContext("2d");
    probe.textBaseline = "alphabetic";
    probe.letterSpacing = "0px";

    const amountText = cleanText(amount) || "—";
    const logoReserve = LOGO_RIGHT + logoWidth + AMOUNT_GAP;
    let width = MIN_WIDTH;
    let amountSize = fitSize(probe, amountText, 700, 100, 56, width - PADDING_X - logoReserve);
    probe.font = `700 ${amountSize}px Inter`;
    let amountWidth = probe.measureText(amountText).width;
    const needed = Math.ceil(amountWidth + PADDING_X + logoReserve);
    if (needed > width) {
        width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, needed));
        amountSize = fitSize(probe, amountText, 700, 100, 56, width - PADDING_X - logoReserve);
        probe.font = `700 ${amountSize}px Inter`;
        amountWidth = probe.measureText(amountText).width;
    }
    const contentWidth = width - PADDING_X * 2;

    probe.font = `400 ${NAME_SIZE}px "Card Serif"`;
    const nameLines = limitLines(
        probe,
        wrapText(probe, name || "Аноним", contentWidth),
        MAX_NAME_LINES,
        contentWidth
    );
    if (!nameLines.length) nameLines.push("Аноним");

    const quote = quoteLines(probe, message, contentWidth);
    const timeText = cleanText(time);
    let timeLine = "";
    if (timeText) {
        probe.font = `400 ${TIME_SIZE}px "Card Serif"`;
        timeLine = limitLines(probe, wrapText(probe, timeText, contentWidth), 1, contentWidth)[0];
    }

    probe.font = `700 ${amountSize}px Inter`;
    const amountBox = inkHeight(probe.measureText(amountText), amountSize);
    probe.font = `400 ${NAME_SIZE}px "Card Serif"`;
    const nameBoxes = nameLines.map((line) => inkHeight(probe.measureText(line), NAME_SIZE));
    probe.font = `400 ${MESSAGE_SIZE}px "Card Serif Italic"`;
    const quoteBoxes = quote.lines.map((line) => inkHeight(probe.measureText(line), MESSAGE_SIZE));
    probe.font = `400 ${TIME_SIZE}px "Card Serif"`;
    const timeBox = timeLine ? inkHeight(probe.measureText(timeLine), TIME_SIZE) : null;

    const amountTop = 86;
    let cursor = amountTop + amountBox.height + 26;
    const nameTop = cursor;
    cursor += nameBoxes.reduce((sum, box) => sum + box.height, 0) + Math.max(0, nameLines.length - 1) * 10;
    let ruleY = 0;
    let quoteTop = 0;
    if (quote.lines.length) {
        cursor += 22;
        ruleY = cursor;
        cursor += 28;
        quoteTop = cursor;
        cursor += quoteBoxes.reduce((sum, box) => sum + box.height, 0) + Math.max(0, quote.lines.length - 1) * 12;
    }
    let timeTop = 0;
    if (timeBox) {
        cursor += quote.lines.length ? 44 : 32;
        timeTop = cursor;
        cursor += timeBox.height;
    }
    const height = Math.round(cursor + PADDING_BOTTOM);

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.textBaseline = "alphabetic";
    ctx.letterSpacing = "0px";
    paintPaper(ctx, width, height);
    ctx.drawImage(logo, width - LOGO_RIGHT - logoWidth, LOGO_TOP, logoWidth, LOGO_HEIGHT);

    ctx.fillStyle = COLOR.text;
    ctx.font = `700 ${amountSize}px Inter`;
    ctx.fillText(amountText, PADDING_X, amountTop + amountBox.ascent);

    ctx.font = `400 ${NAME_SIZE}px "Card Serif"`;
    let lineTop = nameTop;
    nameLines.forEach((line, index) => {
        const box = nameBoxes[index];
        ctx.fillText(line, PADDING_X, lineTop + box.ascent);
        lineTop += box.height + (index < nameLines.length - 1 ? 10 : 0);
    });

    if (quote.lines.length) {
        ctx.strokeStyle = COLOR.rule;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(PADDING_X, ruleY);
        ctx.lineTo(PADDING_X + 64, ruleY);
        ctx.stroke();

        ctx.fillStyle = COLOR.message;
        ctx.font = `400 ${MESSAGE_SIZE}px "Card Serif Italic"`;
        lineTop = quoteTop;
        quote.lines.forEach((line, index) => {
            const box = quoteBoxes[index];
            const x = index === 0 ? PADDING_X : PADDING_X + quote.hang;
            ctx.fillText(line, x, lineTop + box.ascent);
            lineTop += box.height + (index < quote.lines.length - 1 ? 12 : 0);
        });
    }

    if (timeLine) {
        ctx.fillStyle = COLOR.time;
        ctx.font = `400 ${TIME_SIZE}px "Card Serif"`;
        ctx.fillText(timeLine, PADDING_X, timeTop + timeBox.ascent);
    }

    return canvas.toBuffer("image/png");
}

module.exports = { renderDonationCard };

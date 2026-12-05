///Токены
const  { telegramToken, daToken } = require("./config.json");
//Последнее событие: отсекаем только мгновенный повтор одного и того же id
let lastEventId = null;
let lastEventAt = 0;

///TELEGRAM
const { Telegraf } = require('telegraf');
const bot = new Telegraf(telegramToken);

//--Запуск бота
bot.launch(
{dropPendingUpdates: true,},
console.log("Telegram bot started"));

//--команда для получения user id
bot.hears('/id', (ctx) => ctx.reply(`Ваш id: ${ctx.message.from.id}`));

//--Адресат
const channel = "672954965"; //id-пользователя || идентификатор канала/чата
const threadId = ""; //id ветки/топика/трэда для супергрупп

///SOCKET DA
const socket = require('socket.io-client')
.connect("wss://socket11.donationalerts.com:443", { transports: ["websocket"] },
{reconnection: true,
                    reconnectionDelay: 1000,
                    reconnectionDelayMax: 5000,
                    reconnectionAttempts: Infinity    
});
  socket.emit('add-user', {
  token: daToken,
  type: "minor"
});

//Connect
socket.on('connect', function(data){
    console.log('Connected to Donation Alerts');
});
//Error
socket.on("connect_error", (err) => {
    console.error(`Donation Alerts Connection Error! ${err.message}`);
    process.exit(0);
});
//Disconnect
socket.on('disconnect', () => {
    console.log('Donation Alerts Disconnected!');
    process.exit(0);
});

///Отлов событий
socket.on('donation', function(msg){

let event;
try {
    event = JSON.parse(msg);
} catch (err) {
    console.error('Donation parse error:', err.message);
    return;
}

//--DONATION
if (event.alert_type === '1' || event.alert_type === 1) {
    const now = Date.now();
    if (lastEventId === event.id && now - lastEventAt < 3000) {return}
    if (event.username === null){ event.username = 'Аноним'}
    lastEventId = event.id;
    lastEventAt = now;
    const esc = (value) => String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    const currency = event.currency === "RUB" ? "₽" : esc(event.currency);
    const lines = [
        "💸 <b>Новый донат</b>",
        `Имя: <b>${esc(event.username)}</b>`,
        `Сумма: <b>${esc(event.amount_formatted)} ${currency}</b>`
    ];
    if (event.message && String(event.message).trim()) {
        lines.push(`<blockquote>${esc(event.message)}</blockquote>`);
    }
    const text = lines.join("\n");
    console.log(text.replace(/<[^>]+>/g, ""));
    bot.telegram.sendMessage(channel, text, { parse_mode: "HTML" }).catch((err) => {
        console.error('Telegram send error:', err.message);
    });
//Для супер-групп с указанием id ветки/топика
//bot.telegram.sendMessage(channel, text, { parse_mode: "HTML", message_thread_id: threadId });
    }
});

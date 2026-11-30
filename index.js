import { Bot, InlineKeyboard, InputFile } from "grammy";
import ytSearch from "yt-search";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const ytdl = require("@distube/ytdl-core");


// Вставь сюда свой актуальный токен от @BotFather
const BOT_TOKEN = process.env.BOT_TOKEN || "9087239488:AAFgxxGBQP8Z36eO8JG2sL2P2sdC_5HjVVQ";

const bot = new Bot(BOT_TOKEN);

// Временное хранилище данных о треках для кнопок (чтобы не превышать лимит Telegram в 64 байта на кнопку)
const trackCache = new Map();

bot.command("start", async (ctx) => {
  await ctx.reply(
    "Привет! 🎧 Я твой личный музыкальный плеер.\n\nНапиши название трека или исполнителя — я найду его и пришлю аудиофайлом прямо сюда!"
  );
});

// 1. Поиск треков и вывод кнопок
bot.on("message:text", async (ctx) => {
  const query = ctx.message.text.trim();
  if (!query || query.startsWith("/")) return;

  const statusMsg = await ctx.reply("🔎 Ищу треки...");

  try {
    const searchResult = await ytSearch(query);
    const videos = searchResult?.videos?.slice(0, 5) || [];

    if (videos.length === 0) {
      await ctx.api.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        "😔 Ничего не нашёл по этому запросу."
      );
      return;
    }

    const keyboard = new InlineKeyboard();

    videos.forEach((video) => {
      // Сохраняем информацию о треке по его ID
      trackCache.set(video.videoId, {
        title: video.title,
        author: video.author?.name || "Неизвестный исполнитель",
        duration: video.seconds || 0,
        url: video.url,
      });

      const duration = video.timestamp ? `[${video.timestamp}] ` : "";
      // Обрезаем длинные названия, чтобы кнопка выглядела аккуратно
      const btnText = `🎵 ${duration}${video.title}`.slice(0, 60);
      keyboard.text(btnText, `dl:${video.videoId}`).row();
    });

    await ctx.api.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      `🎧 Результаты по запросу «${query}»:\nНажми на трек, чтобы слушать:`,
      { reply_markup: keyboard }
    );
  } catch (error) {
    console.error("Ошибка поиска:", error);
    await ctx.api.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      "Ошибка при поиске. Попробуй ещё раз."
    );
  }
});

// 2. Скачивание и отправка аудио при нажатии на кнопку
bot.callbackQuery(/^dl:(.+)$/, async (ctx) => {
  const videoId = ctx.match[1];
  const track = trackCache.get(videoId);
  const url = track?.url || `https://youtube.com{videoId}`;

  // Убираем часики загрузки на кнопке
  await ctx.answerCallbackQuery({ text: "Загружаю трек..." });
  const loadingMsg = await ctx.reply("⏳ Скачиваю аудио, подожди пару секунд...");

  try {
    // Получаем поток только с аудиодорожкой
    const audioStream = ytdl(url, {
      filter: "audioonly",
      quality: "highestaudio",
    });

    // Отправляем поток в Telegram как аудиофайл (появится встроенный плеер)
    await ctx.replyWithAudio(new InputFile(audioStream, `${track?.title || "track"}.mp3`), {
      title: track?.title || "Аудиозапись",
      performer: track?.author || "@my_musicmega_bot",
      duration: track?.duration || undefined,
    });

    // Удаляем сообщение "Скачиваю аудио..."
    await ctx.api.deleteMessage(ctx.chat.id, loadingMsg.message_id).catch(() => {});
  } catch (error) {
    console.error("Ошибка скачивания:", error);
    await ctx.api.editMessageText(
      ctx.chat.id,
      loadingMsg.message_id,
      "❌ Не удалось скачать этот трек (возможно, стоит защита от скачивания или файл слишком большой)."
    );
  }
});

bot.start();
console.log("Музыкальный бот-плеер запущен!");

import express from "express";
import { Bot, InlineKeyboard, InputFile } from "grammy";
import ytSearch from "yt-search";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const ytdl = require("@distube/ytdl-core");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BOT_TOKEN = process.env.BOT_TOKEN;
const PORT = process.env.PORT || 3000;

const bot = new Bot(BOT_TOKEN);
const app = express();

// 1. Раздаем интерфейс Mini App из папки public
app.use(express.static(path.join(__dirname, "public")));

// 2. Проверка жизни сервера (для Render и UptimeRobot)
app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

// 3. Умный музыкальный поиск для Mini App (как в Spotify)
app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json();

    // Ищем с акцентом на музыку/аудио, чтобы отсеять мультики и длинные видео
    const result = await ytSearch(`${query} audio`);
    const qLower = query.toLowerCase();

    const tracks = (result.videos ||)
      // Оставляем треки длиной от 30 секунд до 15 минут
      .filter((v) => v.seconds >= 30 && v.seconds <= 900)
      // Поднимаем наверх точные совпадения по названию, затем сортируем по популярности (просмотрам)
      .sort((a, b) => {
        const aMatch = a.title.toLowerCase().includes(qLower) ? 1 : 0;
        const bMatch = b.title.toLowerCase().includes(qLower) ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
        return (b.views || 0) - (a.views || 0);
      })
      .slice(0, 15);

    res.json(tracks);
  } catch (error) {
    console.error("Ошибка поиска API:", error);
    res.status(500).json({ error: "Search failed" });
  }
});

// 4. API стриминга аудио в Mini App
app.get("/api/stream/:videoId", (req, res) => {
  try {
    const url = `https://youtube.com{req.params.videoId}`;
    res.setHeader("Content-Type", "audio/mpeg");
    const stream = ytdl(url, { filter: "audioonly", quality: "highestaudio" });
    stream.on("error", () => {
      if (!res.headersSent) res.status(500).end();
    });
    stream.pipe(res);
  } catch (error) {
    if (!res.headersSent) res.status(500).end();
  }
});

// 5. Обычный чат-бот (поиск и скачивание MP3 в чат)
const trackCache = new Map();

bot.command("start", async (ctx) => {
  await ctx.reply(
    "Привет! 🎧 Нажми кнопку меню слева внизу, чтобы открыть плеер в стиле Spotify, или просто напиши название трека прямо сюда!"
  );
});

bot.on("message:text", async (ctx) => {
  const query = ctx.message.text.trim();
  if (!query || query.startsWith("/")) return;

  const statusMsg = await ctx.reply("🔎 Ищу треки...");
  try {
    const searchResult = await ytSearch(`${query} audio`);
    const videos = (searchResult?.videos ||).filter((v) => v.seconds >= 30 && v.seconds <= 900).slice(0, 5);
    if (videos.length === 0) {
      await ctx.api.editMessageText(ctx.chat.id, statusMsg.message_id, "😔 Ничего не нашёл.");
      return;
    }

    const keyboard = new InlineKeyboard();
    videos.forEach((video) => {
      trackCache.set(video.videoId, {
        title: video.title,
        author: video.author?.name || "Неизвестный исполнитель",
        duration: video.seconds || 0,
        url: video.url,
      });
      const duration = video.timestamp ? `[${video.timestamp}] ` : "";
      keyboard.text(`🎵 ${duration}${video.title}`.slice(0, 60), `dl:${video.videoId}`).row();
    });

    await ctx.api.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      `🎧 Результаты по запросу «${query}»:`,
      { reply_markup: keyboard }
    );
  } catch (error) {
    await ctx.api.editMessageText(ctx.chat.id, statusMsg.message_id, "Ошибка при поиске.");
  }
});

bot.callbackQuery(/^dl:(.+)$/, async (ctx) => {
  const videoId = ctx.match;
  const track = trackCache.get(videoId);
  const url = track?.url || `https://youtube.com{videoId}`;

  await ctx.answerCallbackQuery({ text: "Загружаю трек..." });
  const loadingMsg = await ctx.reply("⏳ Скачиваю аудио...");

  try {
    const audioStream = ytdl(url, { filter: "audioonly", quality: "highestaudio" });
    await ctx.replyWithAudio(new InputFile(audioStream, `${track?.title || "track"}.mp3`), {
      title: track?.title || "Аудиозапись",
      performer: track?.author || "@my_musicmega_bot",
      duration: track?.duration || undefined,
    });
    await ctx.api.deleteMessage(ctx.chat.id, loadingMsg.message_id).catch(() => {});
  } catch (error) {
    await ctx.api.editMessageText(
      ctx.chat.id,
      loadingMsg.message_id,
      "❌ Не удалось скачать трек (ограничение YouTube)."
    );
  }
});

bot.catch((err) => console.error("Ошибка бота:", err));

// Запуск веб-сервера на порту Render и запуск бота
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Сервер Mini App запущен на порту ${PORT}`);
});

bot.start();
console.log("Музыкальный бот-плеер запущен!");

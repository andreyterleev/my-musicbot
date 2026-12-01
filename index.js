import express from "express";
import { Bot } from "grammy";
import YTMusic from "ytmusic-api";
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

// Инициализируем API YouTube Music
const ytmusic = new YTMusic();
await ytmusic.initialize();

// Раздаём интерфейс Mini App из папки public
app.use(express.static(path.join(__dirname, "public")));

// Проверка жизни сервера (для Render и UptimeRobot)
app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

// Поиск СТРОГО по песням из каталога YouTube Music без фильмов и подкастов
app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json([]);

    const songs = await ytmusic.searchSongs(query);

    const tracks = (songs || [])
      // Отсеиваем всё, что короче 30 секунд и длиннее 12 минут (720 сек), а также фильмы/выпуски
      .filter((song) => {
        const dur = song.duration || 0;
        const titleLower = (song.name || "").toLowerCase();
        const isNotMovie =
          !titleLower.includes("фильм") &&
          !titleLower.includes("серия") &&
          !titleLower.includes("выпуск");
        return dur >= 30 && dur <= 720 && isNotMovie;
      })
      .slice(0, 15)
      .map((song) => {
        const mins = Math.floor((song.duration || 0) / 60);
        const secs = String((song.duration || 0) % 60).padStart(2, "0");
        const timestamp = song.duration ? `${mins}:${secs}` : "";

        const thumbnails = song.thumbnails || [];
        const bestThumb = thumbnails[thumbnails.length - 1]?.url || "";

        return {
          videoId: song.videoId,
          title: song.name,
          author: song.artist?.name || "Исполнитель",
          timestamp,
          thumbnail: bestThumb,
        };
      });

    res.json(tracks);
  } catch (error) {
    console.error("Ошибка поиска YTMusic:", error);
    res.status(500).json({ error: "Search failed" });
  }
});

// Потоковое воспроизведение студийного аудио в Mini App
app.get("/api/stream/:videoId", (req, res) => {
  try {
    const url = `https://youtube.com{req.params.videoId}`;
    res.setHeader("Content-Type", "audio/mpeg");
    const stream = ytdl(url, { filter: "audioonly", quality: "highestaudio" });
    stream.on("error", (err) => {
      console.error("Ошибка потока:", err.message);
      if (!res.headersSent) res.status(500).end();
    });
    stream.pipe(res);
  } catch (error) {
    if (!res.headersSent) res.status(500).end();
  }
});

// Команда /start в чате Telegram
bot.command("start", async (ctx) => {
  await ctx.reply(
    "Привет! 🎧 Нажми кнопку меню слева внизу, чтобы открыть плеер в стиле Spotify!"
  );
});

bot.catch((err) => console.error("Ошибка бота:", err));

// Запуск сервера и бота
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Сервер YouTube Music запущен на порту ${PORT}`);
});

bot.start();
console.log("Музыкальный бот успешно запущен!");

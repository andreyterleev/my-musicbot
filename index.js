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

// Инициализируем API YouTube Music (только музыка, без видео!)
const ytmusic = new YTMusic();
await ytmusic.initialize();

app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

// Поиск СТРОГО по песням из каталога YouTube Music
app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json();

    // searchSongs возвращает ТОЛЬКО официальные аудио-треки
    const songs = await ytmusic.searchSongs(query);

    const tracks = songs.slice(0, 15).map((song) => {
      // Форматируем длительность из секунд в ММ:СС
      const mins = Math.floor((song.duration || 0) / 60);
      const secs = String((song.duration || 0) % 60).padStart(2, "0");
      const timestamp = song.duration ? `${mins}:${secs}` : "";

      // Берем самую качественную квадратную обложку альбома
      const thumbnails = song.thumbnails ||;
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

// Потоковое воспроизведение студийного аудио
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

bot.command("start", async (ctx) => {
  await ctx.reply(
    "Привет! 🎧 Нажми кнопку меню слева внизу, чтобы открыть плеер в стиле Spotify!"
  );
});

bot.catch((err) => console.error("Ошибка бота:", err));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Сервер YouTube Music запущен на порту ${PORT}`);
});

bot.start();

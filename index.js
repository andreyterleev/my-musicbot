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

const ytmusic = new YTMusic();
await ytmusic.initialize();

app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

// Поиск СТРОГО по песням из каталога YouTube Music без фильмов
app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json([]);

    const songs = await ytmusic.searchSongs(query);

    const tracks = (songs || [])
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

// Исправленный стриминг аудио с поддержкой перемотки
app.get("/api/stream/:videoId", async (req, res) => {
  try {
    const videoId = req.params.videoId;
    const videoUrl = "https://youtube.com" + videoId;

    const info = await ytdl.getInfo(videoUrl);
    const format = ytdl.chooseFormat(info.formats, {
      quality: "highestaudio",
      filter: "audioonly",
    });

    if (!format) {
      return res.status(404).send("Аудиопоток не найден");
    }

    res.setHeader("Content-Type", format.mimeType || "audio/webm");
    res.setHeader("Accept-Ranges", "bytes");

    const stream = ytdl.downloadFromInfo(info, { format });
    stream.on("error", (err) => {
      console.error("Ошибка потока:", err.message);
      if (!res.headersSent) res.status(500).end();
    });

    stream.pipe(res);
  } catch (error) {
    console.error("Ошибка стриминга:", error.message);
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
console.log("Музыкальный бот успешно запущен!");

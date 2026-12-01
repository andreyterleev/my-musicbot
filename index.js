import express from "express";
import { Bot } from "grammy";
import SoundCloud from "soundcloud-scraper";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BOT_TOKEN = process.env.BOT_TOKEN;
const PORT = process.env.PORT || 3000;

const bot = new Bot(BOT_TOKEN);
const app = express();
const scClient = new SoundCloud.Client();

// Кэш ссылок на треки по ID
const trackUrls = new Map();

app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

// 1. Поиск треков напрямую в SoundCloud (без банов и фильмов)
app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json(new Array());

    const results = await scClient.search(query, "track");
    const tracks = (results || []).slice(0, 15).map((item) => {
      const id = String(item.id);
      trackUrls.set(id, item.url);

      // Форматируем длительность из миллисекунд в ММ:СС
      const totalSec = Math.floor((item.duration || 0) / 1000);
      const mins = Math.floor(totalSec / 60);
      const secs = String(totalSec % 60).padStart(2, "0");

      return {
        videoId: id,
        title: item.name,
        author: item.author?.name || "SoundCloud",
        timestamp: totalSec ? `${mins}:${secs}` : "",
        thumbnail: item.thumbnail || "",
      };
    });

    res.json(tracks);
  } catch (error) {
    console.error("Ошибка поиска SoundCloud:", error);
    res.status(500).json({ error: "Search failed" });
  }
});

// 2. Прямой MP3-стриминг с SoundCloud
app.get("/api/stream/:id", async (req, res) => {
  try {
    const trackUrl = trackUrls.get(req.params.id);
    if (!trackUrl) {
      return res.status(404).send("Трек не найден, обновите поиск");
    }

    const song = await scClient.getSongInfo(trackUrl);
    const stream = await song.downloadProgressive();

    res.setHeader("Content-Type", "audio/mpeg");
    stream.on("error", (err) => {
      console.error("Ошибка потока SC:", err.message);
      if (!res.headersSent) res.status(500).end();
    });

    stream.pipe(res);
  } catch (error) {
    console.error("Ошибка стриминга SC:", error.message);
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
  console.log(`Сервер SoundCloud запущен на порту ${PORT}`);
});

bot.start();

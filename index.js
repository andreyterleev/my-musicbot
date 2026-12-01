import express from "express";
import { Bot } from "grammy";
import YTMusic from "ytmusic-api";
import path from "path";
import { fileURLToPath } from "url";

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

app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json(new Array());

    const songs = await ytmusic.searchSongs(query);
    const list = Array.isArray(songs) ? songs : new Array();

    const tracks = list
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

        const thumbs = Array.isArray(song.thumbnails) ? song.thumbnails : new Array();
        const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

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
    console.error("Ошибка поиска:", error);
    res.status(500).json({ error: "Search failed" });
  }
});

bot.command("start", async (ctx) => {
  await ctx.reply("Привет! 🎧 Нажми кнопку меню слева внизу, чтобы открыть плеер в стиле Spotify!");
});

bot.catch((err) => console.error("Ошибка бота:", err));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});

bot.start();

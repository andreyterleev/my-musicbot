import express from "express";
import { Bot } from "grammy";
import YTMusic from "ytmusic-api";
import { spawn } from "child_process";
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

// Поиск СТРОГО по песням из каталога YouTube Music без фильмов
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
    console.error("Ошибка поиска YTMusic:", error);
    res.status(500).json({ error: "Search failed" });
  }
});

// Потоковый стриминг через yt-dlp (обходит блокировки YouTube на серверах)
app.get("/api/stream/:videoId", (req, res) => {
  const videoId = req.params.videoId;
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return res.status(400).send("Invalid ID");
  }

  // Собираем ссылку по частям, чтобы при копировании ничего не обрезалось
  const host = "https://youtube.com";
  const pathPart = "/watch?v=";
  const videoUrl = host + pathPart + videoId;

  res.setHeader("Content-Type", "audio/mp4");

  // Запускаем yt-dlp для прямой отдачи аудиопотока m4a (отлично играет на iOS, Android и ПК)
  const ytdlp = spawn("yt-dlp", [
    "-f", "bestaudio[ext=m4a]/bestaudio",
    "--extractor-args", "youtube:player_client=android,web",
    "-o", "-",
    videoUrl,
  ]);

  ytdlp.stdout.pipe(res);

  ytdlp.stderr.on("data", (data) => {
    const msg = data.toString();
    if (msg.includes("ERROR")) {
      console.error("yt-dlp error:", msg);
    }
  });

  req.on("close", () => {
    ytdlp.kill();
  });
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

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

function formatSongs(songs) {
  const list = Array.isArray(songs) ? songs : new Array();
  return list
    .filter((song) => {
      const dur = song.duration || 0;
      const titleLower = (song.name || "").toLowerCase();
      const isNotMovie =
        !titleLower.includes("фильм") &&
        !titleLower.includes("серия") &&
        !titleLower.includes("выпуск");
      return song.videoId && dur >= 30 && dur <= 720 && isNotMovie;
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
}

// 1. Поиск треков (или всех хитов конкретного исполнителя)
app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json(new Array());

    const songs = await ytmusic.searchSongs(query);
    res.json(formatSongs(songs));
  } catch (error) {
    console.error("Ошибка поиска:", error);
    res.status(500).json({ error: "Search failed" });
  }
});

// 2. Главная страница (рекомендации)
app.get("/api/home", async (req, res) => {
  try {
    const queries = ["популярные треки 2026", "хиты русской музыки", "top global hits"];
    const randomQuery = queries[Math.floor(Math.random() * queries.length)];
    const songs = await ytmusic.searchSongs(randomQuery);
    res.json(formatSongs(songs));
  } catch (error) {
    console.error("Ошибка главной:", error);
    res.status(500).json({ error: "Home failed" });
  }
});

// 3. Бесконечная волна (похожие треки)
app.get("/api/upnext/:videoId", async (req, res) => {
  try {
    const { videoId } = req.params;
    const related = await ytmusic.getUpNexts(videoId);
    const list = Array.isArray(related) ? related : new Array();

    const formatted = list
      .filter((item) => item.videoId && item.videoId !== videoId)
      .slice(0, 10)
      .map((item) => {
        const thumbs = Array.isArray(item.thumbnails) ? item.thumbnails : new Array();
        const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";
        return {
          videoId: item.videoId,
          title: item.title || "Рекомендация",
          author: item.artists?.name || item.artist?.name || "Похожий трек",
          timestamp: "",
          thumbnail: bestThumb,
        };
      });

    res.json(formatted);
  } catch (error) {
    console.error("Ошибка рекомендаций:", error);
    res.json(new Array());
  }
});

// 4. Текст песни (Караоке) для текущего трека
app.get("/api/lyrics/:videoId", async (req, res) => {
  try {
    const { videoId } = req.params;
    const lyrics = await ytmusic.getLyrics(videoId);
    if (Array.isArray(lyrics) && lyrics.length > 0) {
      res.json({ lyrics: lyrics.join("\n") });
    } else if (typeof lyrics === "string" && lyrics.trim()) {
      res.json({ lyrics: lyrics });
    } else {
      res.json({ lyrics: "Текст для этого трека пока не добавлен в базу." });
    }
  } catch (error) {
    res.json({ lyrics: "Не удалось загрузить текст песни." });
  }
});

bot.command("start", async (ctx) => {
  const myDomain = "my-musicbot-q0oo." + "onrender.com";
  const siteUrl = "https://" + myDomain;

  await ctx.reply(
    "🎧 *Твой личный Spotify готов!*\n\n" +
    "• Нажми кнопку *«Открыть плеер»* слева внизу, чтобы слушать прямо в Telegram.\n" +
    "• Или открой плеер в браузере (включи *«Версия для ПК»*, чтобы слушать с выключенным экраном):",
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🌐 Открыть сайт плеера (для фона)", url: siteUrl }]
        ]
      }
    }
  );
});

bot.catch((err) => console.error("Ошибка бота:", err));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Сервер Spotify 3.0 запущен на порту ${PORT}`);
});

bot.start();

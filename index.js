import express from "express";
import { Bot } from "grammy";
import YTMusic from "ytmusic-api";
import path from "path";
import zlib from "zlib";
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

// Генерация валидного PNG 512x512 фирменного зелёного цвета Spotify (#1DB954)
function createSolidPng(width, height, r, g, b) {
  const rowSize = width * 4 + 1;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    raw.writeUInt8(0, y * rowSize);
    for (let x = 0; x < width; x++) {
      const idx = y * rowSize + 1 + x * 4;
      raw.writeUInt8(r, idx);
      raw.writeUInt8(g, idx + 1);
      raw.writeUInt8(b, idx + 2);
      raw.writeUInt8(255, idx + 3);
    }
  }
  const compressed = zlib.deflateSync(raw);
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c;
  }
  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc = crcTable[(crc ^ buf.readUInt8(i)) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const name = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
    return Buffer.concat([len, name, data, crcBuf]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(6, 9);

  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

const appIconPng = createSolidPng(512, 512, 29, 185, 84);

app.get("/icon.png", (req, res) => {
  res.setHeader("Content-Type", "image/png");
  res.send(appIconPng);
});

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

function formatSongs(songs) {
  const list = Array.isArray(songs) ? songs : new Array();
  return list
    .filter((song) => {
      const dur = song.duration || 0;
      const titleLower = (song.name || song.title || "").toLowerCase();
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
        title: song.name || song.title,
        author: song.artist?.name || song.artists?.name || "Исполнитель",
        timestamp,
        thumbnail: bestThumb,
      };
    });
}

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

app.get("/api/for-you", async (req, res) => {
  try {
    const seed = (req.query.seed || "").trim();
    if (!seed) return res.json(new Array());

    const songs = await ytmusic.searchSongs(`${seed} похожие треки`);
    const formatted = formatSongs(songs);
    for (let i = formatted.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = formatted[i];
      formatted[i] = formatted[j];
      formatted[j] = tmp;
    }
    res.json(formatted.slice(0, 10));
  } catch (error) {
    res.json(new Array());
  }
});

app.get("/api/upnext/:videoId", async (req, res) => {
  try {
    const { videoId } = req.params;
    const artist = (req.query.artist || "").trim();
    const title = (req.query.title || "").trim();

    let combined = new Array();

    try {
      const related = await ytmusic.getUpNexts(videoId);
      const list = Array.isArray(related) ? related : new Array();
      list.forEach((item) => {
        if (item.videoId && item.videoId !== videoId) {
          const thumbs = Array.isArray(item.thumbnails) ? item.thumbnails : new Array();
          const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";
          combined.push({
            videoId: item.videoId,
            title: item.title || "Рекомендация",
            author: item.artists?.name || item.artist?.name || "Похожий трек",
            timestamp: "",
            thumbnail: bestThumb,
          });
        }
      });
    } catch (e) {}

    if (combined.length < 6 && artist) {
      try {
        const vibeSongs = await ytmusic.searchSongs(`${artist} ${title} похожие треки`);
        const formattedVibe = formatSongs(vibeSongs);
        formattedVibe.forEach((v) => {
          if (v.videoId !== videoId && !combined.some((c) => c.videoId === v.videoId)) {
            combined.push(v);
          }
        });
      } catch (e) {}
    }

    for (let i = combined.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const temp = combined[i];
      combined[i] = combined[j];
      combined[j] = temp;
    }

    res.json(combined.slice(0, 12));
  } catch (error) {
    console.error("Ошибка рекомендаций:", error);
    res.json(new Array());
  }
});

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
  console.log(`Сервер Spotify 4.2 с PNG-иконкой запущен на порту ${PORT}`);
});

bot.start();

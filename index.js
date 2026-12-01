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

function formatSongs(songs, limit = 15) {
  const list = Array.isArray(songs) ? songs : new Array();
  const bannedWords = [
    "фильм", "серия", "выпуск", "интервью", "подкаст", "сборник",
    "мегамикс", "1 hour", "10 hours", "час музыки", "full album", "караоке"
  ];

  const seenIds = new Set();
  return list
    .filter((song) => {
      if (!song || !song.videoId || seenIds.has(song.videoId)) return false;
      const dur = song.duration || 0;
      const titleLower = (song.name || song.title || "").toLowerCase();
      const hasBanned = bannedWords.some((w) => titleLower.includes(w));
      if (hasBanned) return false;
      const validDuration = dur === 0 || (dur >= 60 && dur <= 420);
      if (validDuration) seenIds.add(song.videoId);
      return validDuration;
    })
    .slice(0, limit)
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

function shuffleArray(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

// Собираем чистый плейлист напрямую из топовых треков выбранных артистов
async function buildArtistMix(queries, totalLimit = 15) {
  const results = await Promise.all(
    queries.map(async (q) => {
      try {
        const s = await ytmusic.searchSongs(q);
        return formatSongs(s, 6);
      } catch (e) {
        return new Array();
      }
    })
  );
  const merged = shuffleArray(results.flat());
  const unique = new Array();
  const seen = new Set();
  for (const t of merged) {
    if (!seen.has(t.videoId)) {
      seen.add(t.videoId);
      unique.push(t);
    }
  }
  return unique.slice(0, totalLimit);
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
    const tracks = await buildArtistMix([
      "Тёмный принц треки",
      "Kai Angel 9mice треки",
      "Friendly Thug 52 Ngg треки",
      "Big Baby Tape треки",
      "Toxi$ треки"
    ], 15);
    res.json(tracks);
  } catch (error) {
    console.error("Ошибка главной:", error);
    res.status(500).json({ error: "Home failed" });
  }
});

app.get("/api/mood-playlists", async (req, res) => {
  try {
    const seed = (req.query.seed || "").trim();

    const [tiktokTracks, hypeTracks, energyTracks, chillTracks, vibeTracks] = await Promise.all([
      // 1. Тренды TikTok (молодёжные вирусные звуки и новая школа)
      buildArtistMix([
        "Тёмный принц лучшие треки",
        "Kai Angel 9mice лучшие треки",
        "Toxi$ лучшие треки",
        "Friendly Thug 52 Ngg лучшие треки",
        "Платина лучшие треки"
      ], 15),

      // 2. Хайп недели (главные бэнгеры новой школы)
      buildArtistMix([
        "Big Baby Tape лучшие треки",
        "Aarne лучшие треки",
        "Bushido Zho лучшие треки",
        "Heronwater лучшие треки",
        "Obladaet лучшие треки"
      ], 15),

      // 3. Драйв и Энергия (мощный трэп, фонк и кач)
      buildArtistMix([
        "OG Buda лучшие треки",
        "Mayot лучшие треки",
        "Soda Luv лучшие треки",
        "Yanix лучшие треки",
        "Kordhell лучшие треки"
      ], 15),

      // 4. Ночной Чилл (атмосферный вечерний вайб)
      buildArtistMix([
        "Скриптонит лучшие треки",
        "Saluki лучшие треки",
        "Markul лучшие треки",
        "Pharaoh лучшие треки",
        "Три дня дождя лучшие треки"
      ], 15),

      // 5. Персональный Микс дня на основе твоих вкусов
      seed
        ? buildArtistMix([
            `${seed} лучшие треки`,
            `${seed} похожие треки`,
            `${seed} фиты`
          ], 15)
        : buildArtistMix([
            "Boulevard Depo лучшие треки",
            "Lida лучшие треки",
            "Дора лучшие треки",
            "Мэйби Бэйби лучшие треки",
            "Слава КПСС лучшие треки"
          ], 15)
    ]);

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
    const tracks = await buildArtistMix([
      "Тёмный принц треки",
      "Kai Angel 9mice треки",
      "Friendly Thug 52 Ngg треки",
      "Big Baby Tape треки",
      "Toxi$ треки"
    ], 15);
    res.json(tracks);
  } catch (error) {
    console.error("Ошибка главной:", error);
    res.status(500).json({ error: "Home failed" });
  }
});

app.get("/api/mood-playlists", async (req, res) => {
  try {
    const seed = (req.query.seed || "").trim();

    const [tiktokTracks, hypeTracks, energyTracks, chillTracks, vibeTracks] = await Promise.all([
      // 1. Тренды TikTok (молодёжные вирусные звуки и новая школа)
      buildArtistMix([
        "Тёмный принц лучшие треки",
        "Kai Angel 9mice лучшие треки",
        "Toxi$ лучшие треки",
        "Friendly Thug 52 Ngg лучшие треки",
        "Платина лучшие треки"
      ], 15),

      // 2. Хайп недели (главные бэнгеры новой школы)
      buildArtistMix([
        "Big Baby Tape лучшие треки",
        "Aarne лучшие треки",
        "Bushido Zho лучшие треки",
        "Heronwater лучшие треки",
        "Obladaet лучшие треки"
      ], 15),

      // 3. Драйв и Энергия (мощный трэп, фонк и кач)
      buildArtistMix([
        "OG Buda лучшие треки",
        "Mayot лучшие треки",
        "Soda Luv лучшие треки",
        "Yanix лучшие треки",
        "Kordhell лучшие треки"
      ], 15),

      // 4. Ночной Чилл (атмосферный вечерний вайб)
      buildArtistMix([
        "Скриптонит лучшие треки",
        "Saluki лучшие треки",
        "Markul лучшие треки",
        "Pharaoh лучшие треки",
        "Три дня дождя лучшие треки"
      ], 15),

      // 5. Персональный Микс дня на основе твоих вкусов
      seed
        ? buildArtistMix([
            `${seed} лучшие треки`,
            `${seed} похожие треки`,
            `${seed} фиты`
          ], 15)
        : buildArtistMix([
            "Boulevard Depo лучшие треки",
            "Lida лучшие треки",
            "Дора лучшие треки",
            "Мэйби Бэйби лучшие треки",
            "Слава КПСС лучшие треки"
          ], 15)
    ]);

    res.json([
      {
        id: "tiktok_viral",
        title: "📱 Тренды TikTok",
        subtitle: "Тёмный принц, Kai Angel, 9mice, Toxi$, 52 Ngg",
        gradient: "linear-gradient(135deg, #00c6ff 0%, #fe0979 100%)",
        cover: tiktokTracks.length > 0 ? tiktokTracks.at(0).thumbnail : "",
        tracks: tiktokTracks
      },
      {
        id: "hype_week",
        title: "🔥 Хайп недели",
        subtitle: "Big Baby Tape, Aarne, Bushido Zho, Heronwater",
        gradient: "linear-gradient(135deg, #e13300 0%, #8b1a00 100%)",
        cover: hypeTracks.length > 0 ? hypeTracks.at(0).thumbnail : "",
        tracks: hypeTracks
      },
      {
        id: "mood_energy",
        title: "⚡ Драйв и Энергия",
        subtitle: "OG Buda, Mayot, Soda Luv, Yanix, Kordhell",
        gradient: "linear-gradient(135deg, #1DB954 0%, #0d5c28 100%)",
        cover: energyTracks.length > 0 ? energyTracks.at(0).thumbnail : "",
        tracks: energyTracks
      },
      {
        id: "mood_chill",
        title: "🌙 Ночной Чилл",
        subtitle: "Скриптонит, Saluki, Markul, Pharaoh, 3ДД",
        gradient: "linear-gradient(135deg, #4b38b5 0%, #1d154a 100%)",
        cover: chillTracks.length > 0 ? chillTracks.at(0).thumbnail : "",
        tracks: chillTracks
      },
      {
        id: "mood_vibe",
        title: seed ? `🎧 Микс: ${seed}` : "🎧 Микс дня",
        subtitle: seed ? "Собрано по твоим лайкам и истории" : "Boulevard Depo, Lida, Дора и свежий альт",
        gradient: "linear-gradient(135deg, #f59e0b 0%, #78350f 100%)",
        cover: vibeTracks.length > 0 ? vibeTracks.at(0).thumbnail : "",
        tracks: vibeTracks
      }
    ]);
  } catch (error) {
    console.error("Ошибка авто-плейлистов:", error);
    res.json(new Array());
  }
});

app.get("/api/for-you", async (req, res) => {
  try {
    const seed = (req.query.seed || "").trim();
    if (!seed) return res.json(new Array());

    const songs = await ytmusic.searchSongs(`${seed} похожие треки`);
    const formatted = shuffleArray(formatSongs(songs));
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

    res.json(shuffleArray(combined).slice(0, 12));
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
  console.log(`Сервер Spotify 6.1 (Молодёжные миксы) запущен на порту ${PORT}`);
});

bot.start();

    ]);
  } catch (error) {
    console.error("Ошибка авто-плейлистов:", error);
    res.json(new Array());
  }
});

app.get("/api/for-you", async (req, res) => {
  try {
    const seed = (req.query.seed || "").trim();
    if (!seed) return res.json(new Array());

    const songs = await ytmusic.searchSongs(`${seed} похожие треки`);
    const formatted = shuffleArray(formatSongs(songs));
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

    res.json(shuffleArray(combined).slice(0, 12));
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
  console.log(`Сервер Spotify 6.1 (Молодёжные миксы) запущен на порту ${PORT}`);
});

bot.start();

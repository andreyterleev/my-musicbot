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
// Вспомогательная функция: достаёт всех исполнителей трека через запятую (включая фиты)
function extractAuthors(song, fallbackArtist = "Исполнитель") {
  const names = new Array();
  if (Array.isArray(song.artists) && song.artists.length > 0) {
    song.artists.forEach((a) => {
      if (a && a.name && !names.includes(a.name)) names.push(a.name);
    });
  } else if (song.artist && song.artist.name) {
    names.push(song.artist.name);
  }

  // Если в названии трека указан фит (feat. / ft. / &), добавляем второго артиста
  const titleStr = song.name || song.title || "";
  const featMatch = titleStr.match(/(?:feat\.?|ft\.?|при уч\.?)\s*([^()[\]–-]+?)(?:[()[\]–-]|$)/i);
  if (featMatch && featMatch[1]) {
    featMatch[1].split(/[,&]/).forEach((part) => {
      const clean = part.trim();
      if (clean && !names.some((n) => n.toLowerCase() === clean.toLowerCase())) {
        names.push(clean);
      }
    });
  }

  return names.length > 0 ? names.join(", ") : fallbackArtist;
}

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
        author: extractAuthors(song),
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

app.get("/api/artist-search", async (req, res) => {
  try {
    const query = (req.query.q || "").trim();
    if (!query) return res.json(null);

    const artists = await ytmusic.searchArtists(query);
    const list = Array.isArray(artists) ? artists : new Array();
    const top = list.length > 0 ? list.at(0) : null;

    if (!top || !top.artistId) return res.json(null);

    const thumbs = Array.isArray(top.thumbnails) ? top.thumbnails : new Array();
    const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    res.json({
      artistId: top.artistId,
      name: top.name || query,
      thumbnail: bestThumb
    });
  } catch (error) {
    res.json(null);
  }
});

// Профиль исполнителя: 4 популярных плейлиста + альбомы + популярные треки
app.get("/api/artist-profile", async (req, res) => {
  try {
    const artistId = (req.query.id || "").trim();
    const name = (req.query.name || "").trim();

    let targetId = artistId;
    if (!targetId && name) {
      const found = await ytmusic.searchArtists(name);
      if (Array.isArray(found) && found.length > 0) {
        targetId = found.at(0).artistId;
      }
    }

    const [info, searchedAlbums, searchedPlaylists] = await Promise.all([
      targetId ? ytmusic.getArtist(targetId).catch(() => null) : Promise.resolve(null),
      name ? ytmusic.searchAlbums(name).catch(() => new Array()) : Promise.resolve(new Array()),
      name ? ytmusic.searchPlaylists(`${name} лучшие треки`).catch(() => new Array()) : Promise.resolve(new Array())
    ]);

    const artistName = info?.name || name || "Исполнитель";
    const thumbs = Array.isArray(info?.thumbnails) ? info.thumbnails : new Array();
    const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    // 4 популярных плейлиста исполнителя (идут первыми на странице!)
    const playlists = (Array.isArray(searchedPlaylists) ? searchedPlaylists : new Array())
      .filter((p) => p && p.playlistId)
      .slice(0, 4)
      .map((p) => {
        const pThumbs = Array.isArray(p.thumbnails) ? p.thumbnails : new Array();
        const pCover = pThumbs.length > 0 ? pThumbs[pThumbs.length - 1].url : bestThumb;
        return {
          playlistId: p.playlistId,
          title: p.name || `Плейлист: ${artistName}`,
          subtitle: p.artist?.name || "Популярный плейлист",
          thumbnail: pCover
        };
      });

    // Все альбомы и релизы исполнителя
    const combinedRaw = [
      ...(Array.isArray(info?.albums) ? info.albums : new Array()),
      ...(Array.isArray(info?.singles) ? info.singles : new Array()),
      ...(Array.isArray(searchedAlbums) ? searchedAlbums : new Array())
    ];

    const seenAlbumIds = new Set();
    const albums = new Array();

    for (const a of combinedRaw) {
      if (!a || !a.albumId || seenAlbumIds.has(a.albumId)) continue;
      const aArtist = (a.artist?.name || "").toLowerCase();
      if (aArtist && !aArtist.includes(artistName.toLowerCase()) && !artistName.toLowerCase().includes(aArtist)) {
        continue;
      }
      seenAlbumIds.add(a.albumId);
      const aThumbs = Array.isArray(a.thumbnails) ? a.thumbnails : new Array();
      const aCover = aThumbs.length > 0 ? aThumbs[aThumbs.length - 1].url : bestThumb;
      albums.push({
        albumId: a.albumId,
        title: a.name || "Альбом",
        year: a.year || "",
        thumbnail: aCover
      });
      if (albums.length >= 20) break;
    }

    let topSongs = formatSongs(info?.topSongs || new Array(), 10);
    if (topSongs.length === 0 && artistName) {
      const fallbackSongs = await ytmusic.searchSongs(`${artistName} лучшие треки`);
      topSongs = formatSongs(fallbackSongs, 10);
    }

    res.json({
      artistId: targetId || "",
      name: artistName,
      description: info?.description || `Официальная страница исполнителя ${artistName}`,
      thumbnail: bestThumb,
      playlists,
      albums,
      topSongs
    });
  } catch (error) {
    console.error("Ошибка профиля артиста:", error);
    res.status(500).json({ error: "Artist failed" });
  }
});

// Загрузка треков популярного плейлиста артиста
app.get("/api/playlist/:playlistId", async (req, res) => {
  try {
    const { playlistId } = req.params;
    const videos = await ytmusic.getPlaylistVideos(playlistId);
    res.json({ tracks: formatSongs(videos, 25) });
  } catch (error) {
    res.json({ tracks: new Array() });
  }
});

app.get("/api/album/:albumId", async (req, res) => {
  try {
    const { albumId } = req.params;
    const albumData = await ytmusic.getAlbum(albumId);
    const thumbs = Array.isArray(albumData.thumbnails) ? albumData.thumbnails : new Array();
    const cover = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    const rawSongs = Array.isArray(albumData.songs) ? albumData.songs : new Array();
    const tracks = rawSongs
      .filter((s) => s && s.videoId)
      .map((s) => {
        const mins = Math.floor((s.duration || 0) / 60);
        const secs = String((s.duration || 0) % 60).padStart(2, "0");
        return {
          videoId: s.videoId,
          title: s.name || s.title,
          author: extractAuthors(s, albumData.artist?.name || "Исполнитель"),
          timestamp: s.duration ? `${mins}:${secs}` : "",
          thumbnail: cover
        };
      });

    res.json({
      title: albumData.name || "Альбом",
      artist: albumData.artist?.name || "",
      cover,
      tracks
    });
  } catch (error) {
    res.json({ title: "Альбом", tracks: new Array() });
  }
});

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
    const pool = [
      "Тёмный принц", "Kai Angel", "9mice", "Friendly Thug 52 Ngg",
      "Big Baby Tape", "Toxi$", "Aarne", "Bushido Zho", "Heronwater"
    ];
    const picked = shuffleArray(pool).slice(0, 5).map((a) => `${a} треки`);
    const tracks = await buildArtistMix(picked, 15);
    res.json(tracks);
  } catch (error) {
    console.error("Ошибка главной:", error);
    res.status(500).json({ error: "Home failed" });
  }
});

app.get("/api/mood-playlists", async (req, res) => {
  try {
    const rawSeeds = (req.query.seeds || req.query.seed || "").trim();
    const userArtists = rawSeeds
      ? rawSeeds.split(",").map((s) => s.trim()).filter((s) => s && s !== "Исполнитель")
      : new Array();

    const poolTiktok = [
      "Тёмный принц", "Kai Angel", "9mice", "Toxi$", "Friendly Thug 52 Ngg",
      "Платина", "Madk1d", "Unki", "Whole Lotta Swag", "Voskresenskii"
    ];
    const poolHype = [
      "Big Baby Tape", "Aarne", "Bushido Zho", "Heronwater", "Obladaet",
      "Kizaru", "Icegergert", "Alblak 52", "Skryptonite", "Feduk"
    ];
    const poolEnergy = [
      "OG Buda", "Mayot", "Soda Luv", "Yanix", "Kordhell",
      "Morgenshtern", "gone.fludd", "Cakeboy", "Lida", "CMH"
    ];
    const poolChill = [
      "Скриптонит", "Saluki", "Markul", "Pharaoh", "Три дня дождя",
      "Macan", "Rauf & Faik", "HammAli & Navai", "Boulevard Depo", "Lizer"
    ];

    const pickTiktok = shuffleArray(poolTiktok).slice(0, 5).map((a) => `${a} лучшие треки`);
    const pickHype = shuffleArray(poolHype).slice(0, 5).map((a) => `${a} лучшие треки`);
    const pickEnergy = shuffleArray(poolEnergy).slice(0, 5).map((a) => `${a} лучшие треки`);
    const pickChill = shuffleArray(poolChill).slice(0, 5).map((a) => `${a} лучшие треки`);

    let pickPersonal = new Array();
    if (userArtists.length > 0) {
      const shuffledUser = shuffleArray(userArtists).slice(0, 4);
      shuffledUser.forEach((artist) => {
        pickPersonal.push(`${artist} лучшие треки`);
        pickPersonal.push(`${artist} похожие треки`);
      });
      pickPersonal = pickPersonal.slice(0, 6);
    } else {
      pickPersonal = shuffleArray([...poolTiktok, ...poolChill]).slice(0, 5).map((a) => `${a} треки`);
    }

    const [tiktokTracks, hypeTracks, energyTracks, chillTracks, personalTracks] = await Promise.all([
      buildArtistMix(pickTiktok, 15),
      buildArtistMix(pickHype, 15),
      buildArtistMix(pickEnergy, 15),
      buildArtistMix(pickChill, 15),
      buildArtistMix(pickPersonal, 15)
    ]);

    const personalSub = userArtists.length > 0
      ? `На основе: ${shuffleArray(userArtists).slice(0, 3).join(", ")}`
      : "Обновляется каждый день под твой вкус";

    res.json([
      {
        id: "mood_personal",
        title: "Микс для тебя",
        subtitle: personalSub,
        gradient: "linear-gradient(135deg, #14532d 0%, #092414 100%)",
        cover: personalTracks.length > 0 ? personalTracks.at(0).thumbnail : "",
        tracks: personalTracks
      },
      {
        id: "tiktok_viral",
        title: "Тренды TikTok",
        subtitle: "Свежая ротация вирусных артистов",
        gradient: "linear-gradient(135deg, #1e3a5f 0%, #0f172a 100%)",
        cover: tiktokTracks.length > 0 ? tiktokTracks.at(0).thumbnail : "",
        tracks: tiktokTracks
      },
      {
        id: "hype_week",
        title: "Хайп недели",
        subtitle: "Актуальные релизы новой школы",
        gradient: "linear-gradient(135deg, #4c1d1d 0%, #1c0b0b 100%)",
        cover: hypeTracks.length > 0 ? hypeTracks.at(0).thumbnail : "",
        tracks: hypeTracks
      },
      {
        id: "mood_energy",
        title: "Драйв и Энергия",
        subtitle: "Динамичный ритм на каждый день",
        gradient: "linear-gradient(135deg, #3f3f46 0%, #18181b 100%)",
        cover: energyTracks.length > 0 ? energyTracks.at(0).thumbnail : "",
        tracks: energyTracks
      },
      {
        id: "mood_chill",
        title: "Ночной Чилл",
        subtitle: "Атмосферные треки для вечера",
        gradient: "linear-gradient(135deg, #2e1065 0%, #13072e 100%)",
        cover: chillTracks.length > 0 ? chillTracks.at(0).thumbnail : "",
        tracks: chillTracks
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
    "*Твой личный Spotify готов!*\n\n" +
    "• Нажми кнопку *«Открыть плеер»* слева внизу, чтобы слушать прямо в Telegram.\n" +
    "• Или открой плеер в браузере (включи *«Версия для ПК»*, чтобы слушать с выключенным экраном):",
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "Открыть сайт плеера", url: siteUrl }]
        ]
      }
    }
  );
});

bot.catch((err) => console.error("Ошибка бота:", err));
// 1. Поиск самого исполнителя (для карточки вверху поиска)
app.get("/api/artist-search", async (req, res) => {
  try {
    const query = (req.query.q || "").trim();
    if (!query) return res.json(null);

    const artists = await ytmusic.searchArtists(query);
    const list = Array.isArray(artists) ? artists : new Array();
    const top = list.length > 0 ? list.at(0) : null;

    if (!top || !top.artistId) return res.json(null);

    const thumbs = Array.isArray(top.thumbnails) ? top.thumbnails : new Array();
    const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    res.json({
      artistId: top.artistId,
      name: top.name || query,
      thumbnail: bestThumb
    });
  } catch (error) {
    res.json(null);
  }
});

// 2. Полный профиль исполнителя: фото, описание, топ-треки и все альбомы/плейлисты
app.get("/api/artist-profile", async (req, res) => {
  try {
    const artistId = (req.query.id || "").trim();
    const name = (req.query.name || "").trim();

    let targetId = artistId;
    if (!targetId && name) {
      const found = await ytmusic.searchArtists(name);
      if (Array.isArray(found) && found.length > 0) {
        targetId = found.at(0).artistId;
      }
    }

    if (!targetId) {
      const fallbackSongs = await ytmusic.searchSongs(name);
      return res.json({
        name: name || "Исполнитель",
        description: "Популярные треки исполнителя",
        thumbnail: "",
        topSongs: formatSongs(fallbackSongs, 10),
        albums: new Array()
      });
    }

    const info = await ytmusic.getArtist(targetId);
    const thumbs = Array.isArray(info.thumbnails) ? info.thumbnails : new Array();
    const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    const topSongs = formatSongs(info.topSongs || new Array(), 10);

    // Собираем все альбомы и синглы исполнителя
    const rawAlbums = [
      ...(Array.isArray(info.albums) ? info.albums : new Array()),
      ...(Array.isArray(info.singles) ? info.singles : new Array())
    ];

    const albums = rawAlbums
      .filter((a) => a && a.albumId)
      .slice(0, 12)
      .map((a) => {
        const aThumbs = Array.isArray(a.thumbnails) ? a.thumbnails : new Array();
        const aCover = aThumbs.length > 0 ? aThumbs[aThumbs.length - 1].url : bestThumb;
        return {
          albumId: a.albumId,
          playlistId: a.playlistId || "",
          title: a.name || "Альбом",
          year: a.year || "",
          thumbnail: aCover
        };
      });

    res.json({
      artistId: targetId,
      name: info.name || name,
      description: info.description || `Официальная страница исполнителя ${info.name || name}`,
      thumbnail: bestThumb,
      topSongs,
      albums
    });
  } catch (error) {
    console.error("Ошибка профиля артиста:", error);
    res.status(500).json({ error: "Artist failed" });
  }
});

// 3. Загрузка треков конкретного альбома/плейлиста исполнителя
app.get("/api/album/:albumId", async (req, res) => {
  try {
    const { albumId } = req.params;
    const albumData = await ytmusic.getAlbum(albumId);
    const thumbs = Array.isArray(albumData.thumbnails) ? albumData.thumbnails : new Array();
    const cover = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    const rawSongs = Array.isArray(albumData.songs) ? albumData.songs : new Array();
    const tracks = rawSongs
      .filter((s) => s && s.videoId)
      .map((s) => {
        const mins = Math.floor((s.duration || 0) / 60);
        const secs = String((s.duration || 0) % 60).padStart(2, "0");
        return {
          videoId: s.videoId,
          title: s.name || s.title,
          author: s.artist?.name || albumData.artist?.name || "Исполнитель",
          timestamp: s.duration ? `${mins}:${secs}` : "",
          thumbnail: cover
        };
      });

    res.json({
      title: albumData.name || "Альбом",
      artist: albumData.artist?.name || "",
      cover,
      tracks
    });
  } catch (error) {
    res.json({ title: "Альбом", tracks: new Array() });
  }
});
app.get("/api/artist-profile", async (req, res) => {
  try {
    const artistId = (req.query.id || "").trim();
    const name = (req.query.name || "").trim();

    let targetId = artistId;
    if (!targetId && name) {
      const found = await ytmusic.searchArtists(name);
      if (Array.isArray(found) && found.length > 0) {
        targetId = found.at(0).artistId;
      }
    }

    // Параллельно запрашиваем профиль артиста и поиск всех его альбомов
    const [info, searchedAlbums] = await Promise.all([
      targetId ? ytmusic.getArtist(targetId).catch(() => null) : Promise.resolve(null),
      name ? ytmusic.searchAlbums(name).catch(() => new Array()) : Promise.resolve(new Array())
    ]);

    const artistName = info?.name || name || "Исполнитель";
    const thumbs = Array.isArray(info?.thumbnails) ? info.thumbnails : new Array();
    const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    let topSongs = formatSongs(info?.topSongs || new Array(), 10);
    if (topSongs.length === 0 && artistName) {
      const fallbackSongs = await ytmusic.searchSongs(`${artistName} лучшие треки`);
      topSongs = formatSongs(fallbackSongs, 10);
    }

    // Объединяем альбомы из профиля + синглы + все найденные альбомы через searchAlbums
    const combinedRaw = [
      ...(Array.isArray(info?.albums) ? info.albums : new Array()),
      ...(Array.isArray(info?.singles) ? info.singles : new Array()),
      ...(Array.isArray(searchedAlbums) ? searchedAlbums : new Array())
    ];

    const seenAlbumIds = new Set();
    const albums = new Array();

    for (const a of combinedRaw) {
      if (!a || !a.albumId || seenAlbumIds.has(a.albumId)) continue;
      // Фильтруем, чтобы в альбомы не попадали чужие сборники без имени артиста
      const aArtist = (a.artist?.name || "").toLowerCase();
      if (aArtist && !aArtist.includes(artistName.toLowerCase()) && !artistName.toLowerCase().includes(aArtist)) {
        continue;
      }
      seenAlbumIds.add(a.albumId);
      const aThumbs = Array.isArray(a.thumbnails) ? a.thumbnails : new Array();
      const aCover = aThumbs.length > 0 ? aThumbs[aThumbs.length - 1].url : bestThumb;
      albums.push({
        albumId: a.albumId,
        title: a.name || "Альбом",
        year: a.year || "",
        thumbnail: aCover
      });
      if (albums.length >= 24) break;
    }

    res.json({
      artistId: targetId || "",
      name: artistName,
      description: info?.description || `Официальная страница исполнителя ${artistName}`,
      thumbnail: bestThumb,
      topSongs,
      albums
    });
  } catch (error) {
    console.error("Ошибка профиля артиста:", error);
    res.status(500).json({ error: "Artist failed" });
  }
});
app.get("/api/artist-profile", async (req, res) => {
  try {
    const artistId = (req.query.id || "").trim();
    const name = (req.query.name || "").trim();

    let targetId = artistId;
    if (!targetId && name) {
      const found = await ytmusic.searchArtists(name);
      if (Array.isArray(found) && found.length > 0) {
        targetId = found.at(0).artistId;
      }
    }

    const [info, searchedAlbums, searchedPlaylists] = await Promise.all([
      targetId ? ytmusic.getArtist(targetId).catch(() => null) : Promise.resolve(null),
      name ? ytmusic.searchAlbums(name).catch(() => new Array()) : Promise.resolve(new Array()),
      name ? ytmusic.searchPlaylists(name).catch(() => new Array()) : Promise.resolve(new Array())
    ]);

    const artistName = info?.name || name || "Исполнитель";
    const thumbs = Array.isArray(info?.thumbnails) ? info.thumbnails : new Array();
    const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    // 4 популярных плейлиста
    const playlists = (Array.isArray(searchedPlaylists) ? searchedPlaylists : new Array())
      .filter((p) => p && p.playlistId)
      .slice(0, 4)
      .map((p) => {
        const pThumbs = Array.isArray(p.thumbnails) ? p.thumbnails : new Array();
        const pCover = pThumbs.length > 0 ? pThumbs[pThumbs.length - 1].url : bestThumb;
        return {
          playlistId: p.playlistId,
          title: p.name || `Плейлист: ${artistName}`,
          thumbnail: pCover
        };
      });

    // Все альбомы (без отсева из-за разницы Тимати / Timati!)
    const combinedRaw = [
      ...(Array.isArray(info?.albums) ? info.albums : new Array()),
      ...(Array.isArray(info?.singles) ? info.singles : new Array()),
      ...(Array.isArray(searchedAlbums) ? searchedAlbums : new Array())
    ];

    const seenAlbumIds = new Set();
    const albums = new Array();

    for (const a of combinedRaw) {
      if (!a || !a.albumId || seenAlbumIds.has(a.albumId)) continue;
      seenAlbumIds.add(a.albumId);
      const aThumbs = Array.isArray(a.thumbnails) ? a.thumbnails : new Array();
      const aCover = aThumbs.length > 0 ? aThumbs[aThumbs.length - 1].url : bestThumb;
      albums.push({
        albumId: a.albumId,
        title: a.name || "Альбом",
        year: a.year || "",
        thumbnail: aCover
      });
      if (albums.length >= 16) break;
    }

    let topSongs = formatSongs(info?.topSongs || new Array(), 10);
    if (topSongs.length === 0 && artistName) {
      const fallbackSongs = await ytmusic.searchSongs(`${artistName} лучшие треки`);
      topSongs = formatSongs(fallbackSongs, 10);
    }

    res.json({
      artistId: targetId || "",
      name: artistName,
      description: info?.description || `Официальная страница исполнителя ${artistName}`,
      thumbnail: bestThumb,
      playlists,
      albums,
      topSongs
    });
  } catch (error) {
    res.status(500).json({ error: "Artist failed" });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Сервер Spotify 7.5 (Daily Rotation) запущен на порту ${PORT}`);
});

bot.start();

import express from "express";
import { Bot } from "grammy";
import YTMusic from "ytmusic-api";
import { Innertube, UniversalCache } from "youtubei.js";
import { Readable } from "stream";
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
try {
  await ytmusic.initialize();
} catch (e) {
  console.error("YTMusic init warning:", e.message);
}
let innertube = null;
async function getInnertube() {
  if (!innertube) {
    innertube = await Innertube.create({
      cache: new UniversalCache(false),
      generate_session_locally: true
    });
  }
  return innertube;
}
getInnertube().catch(() => {});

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
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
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
app.get("/api/stream/:videoId", async (req, res) => {
  const { videoId } = req.params;
  if (!videoId || !/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
    return res.status(400).end();
  }

  try {
    const yt = await getInnertube();
    const clients = ["IOS", "ANDROID", "WEB"];
    let audioUrl = null;
    let mimeType = "audio/mp4";

    for (const client of clients) {
      try {
        const info = await yt.getBasicInfo(videoId, client);
        const format = info.chooseFormat({ type: "audio", quality: "best" });
        if (format) {
          const url = format.decipher(yt.session.player);
          if (url) {
            audioUrl = url;
            mimeType = (format.mime_type || "audio/mp4").split(";").at(0);
            break;
          }
        }
      } catch (e) {}
    }
    if (!audioUrl) {
      const pipedHosts = [
        "https://kavin.rocks",
        "https://tokhmi.xyz",
        "https://piped.yt"
      ];
      for (const host of pipedHosts) {
        try {
          const pr = await fetch(`${host}/streams/${videoId}`);
          if (pr.ok) {
            const pd = await pr.json();
            const list = pd.audioStreams || [];
            const best = list.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0)).at(0);
            if (best && best.url) {
              audioUrl = best.url;
              mimeType = best.mimeType || "audio/mp4";
              break;
            }
          }
        } catch (e) {}
      }
    }

    if (!audioUrl) return res.status(404).end();
    const headers = {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"
    };
    if (req.headers.range) {
      headers["Range"] = req.headers.range;
    }

    const upstream = await fetch(audioUrl, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(502).end();
    }

    res.status(upstream.status);
    res.setHeader("Content-Type", upstream.headers.get("content-type") || mimeType);
    res.setHeader("Accept-Ranges", "bytes");
    const cLen = upstream.headers.get("content-length");
    const cRange = upstream.headers.get("content-range");
    if (cLen) res.setHeader("Content-Length", cLen);
    if (cRange) res.setHeader("Content-Range", cRange);

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if (!res.headersSent) res.status(500).end();
  }
});
function isRemixOrGarbage(titleStr) {
  const low = (titleStr || "").toLowerCase();
  const bad = [
    "фильм", "серия", "выпуск", "интервью", "подкаст", "сборник", "мегамикс",
    "1 hour", "10 hours", "час музыки", "full album", "караоке",
    "remix", "ремикс", "slowed", "sped up", "nightcore", "8d",
    "type beat", "instrumental", "минус", "cover", "кавер",
    "2024", "2025", "2026", "mashup", "мэшап", "bootleg", "edit"
  ];
  return bad.some((w) => low.includes(w));
}

function extractAuthors(song, fallbackArtist = "Исполнитель") {
  const names = new Array();
  if (Array.isArray(song.artists) && song.artists.length > 0) {
    song.artists.forEach((a) => {
      if (a && a.name && !names.includes(a.name)) names.push(a.name);
    });
  } else if (song.artist && song.artist.name) {
    names.push(song.artist.name);
  }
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
  const seenIds = new Set();
  return list
    .filter((song) => {
      if (!song || !song.videoId || seenIds.has(song.videoId)) return false;
      const dur = song.duration || 0;
      const title = song.name || song.title || "";
      if (isRemixOrGarbage(title)) return false;
      const validDuration = dur === 0 || (dur >= 60 && dur <= 420);
      if (validDuration) seenIds.add(song.videoId);
      return validDuration;
    })
    .slice(0, limit)
    .map((song) => {
      const mins = Math.floor((song.duration || 0) / 60);
      const secs = String((song.duration || 0) % 60).padStart(2, "0");
      const thumbs = Array.isArray(song.thumbnails) ? song.thumbnails : new Array();
      return {
        videoId: song.videoId,
        title: song.name || song.title,
        author: extractAuthors(song),
        timestamp: song.duration ? `${mins}:${secs}` : "",
        thumbnail: thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "",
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
    const top = Array.isArray(artists) && artists.length > 0 ? artists.at(0) : null;
    if (!top || !top.artistId) return res.json(null);
    const thumbs = Array.isArray(top.thumbnails) ? top.thumbnails : new Array();
    res.json({
      artistId: top.artistId,
      name: top.name || query,
      thumbnail: thumbs.length > 0 ? thumbs[thumbs.length - 1].url : ""
    });
  } catch (e) {
    res.json(null);
  }
});
app.get("/api/artist-profile", async (req, res) => {
  try {
    const artistId = (req.query.id || "").trim();
    const name = (req.query.name || "").trim();

    let targetId = artistId;
    if (!targetId && name) {
      const found = await ytmusic.searchArtists(name).catch(() => new Array());
      if (Array.isArray(found) && found.length > 0) targetId = found.at(0).artistId;
    }

    const [info, searchedAlbums, topSearch] = await Promise.all([
      targetId ? ytmusic.getArtist(targetId).catch(() => null) : Promise.resolve(null),
      name ? ytmusic.searchAlbums(name).catch(() => new Array()) : Promise.resolve(new Array()),
      name ? ytmusic.searchSongs(name).catch(() => new Array()) : Promise.resolve(new Array())
    ]);

    const artistName = info?.name || name || "Исполнитель";
    const qLow = name.toLowerCase();
    const aLow = artistName.toLowerCase();

    const isExactArtist = (authorStr) => {
      if (!authorStr) return false;
      const authors = authorStr.split(",").map((s) => s.trim().toLowerCase());
      return authors.some((au) => (qLow && au === qLow) || (aLow && au === aLow));
    };

    const thumbs = Array.isArray(info?.thumbnails) ? info.thumbnails : new Array();
    const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";

    const officialRaw = [
      ...(Array.isArray(info?.albums) ? info.albums : new Array()),
      ...(Array.isArray(info?.singles) ? info.singles : new Array())
    ];
    const extraRaw = (Array.isArray(searchedAlbums) ? searchedAlbums : new Array())
      .filter((a) => isExactArtist(a?.artist?.name) && !isRemixOrGarbage(a?.name));

    const seenAlb = new Set();
    const albums = new Array();
    for (const a of [...officialRaw, ...extraRaw]) {
      if (!a || !a.albumId || seenAlb.has(a.albumId) || isRemixOrGarbage(a.name)) continue;
      seenAlb.add(a.albumId);
      const aThumbs = Array.isArray(a.thumbnails) ? a.thumbnails : new Array();
      albums.push({
        albumId: a.albumId,
        title: a.name || "Альбом",
        year: a.year || "",
        thumbnail: aThumbs.length > 0 ? aThumbs[aThumbs.length - 1].url : bestThumb
      });
      if (albums.length >= 20) break;
    }

    let topSongs = formatSongs(info?.topSongs || new Array(), 25).slice(0, 15);
    if (topSongs.length < 5) {
      const cleanSearch = formatSongs(topSearch, 40).filter((t) => isExactArtist(t.author));
      const seenIds = new Set(topSongs.map((t) => t.videoId));
      for (const s of cleanSearch) {
        if (!seenIds.has(s.videoId)) {
          seenIds.add(s.videoId);
          topSongs.push(s);
        }
        if (topSongs.length >= 15) break;
      }
    }

    res.json({
      artistId: targetId || "",
      name: artistName,
      description: info?.description || `Официальная дискография • ${artistName}`,
      thumbnail: bestThumb || (topSongs.length > 0 ? topSongs.at(0).thumbnail : ""),
      albums,
      topSongs
    });
  } catch (error) {
    res.status(500).json({ error: "Artist failed" });
  }
});
app.get("/api/album/:albumId", async (req, res) => {
  try {
    const albumData = await ytmusic.getAlbum(req.params.albumId);
    const thumbs = Array.isArray(albumData.thumbnails) ? albumData.thumbnails : new Array();
    const cover = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "";
    const tracks = (Array.isArray(albumData.songs) ? albumData.songs : new Array())
      .filter((s) => s && s.videoId && !isRemixOrGarbage(s.name || s.title))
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
    res.json({ title: albumData.name || "Альбом", tracks });
  } catch (e) {
    res.json({ title: "Альбом", tracks: new Array() });
  }
});

app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json(new Array());
    const songs = await ytmusic.searchSongs(query);
    res.json(formatSongs(songs, 18));
  } catch (e) {
    res.status(500).json({ error: "Search failed" });
  }
});

app.get("/api/home", async (req, res) => {
  try {
    const pool = ["Тёмный принц", "Kai Angel", "9mice", "Friendly Thug 52 Ngg", "Big Baby Tape", "Toxi$", "Aarne", "Bushido Zho", "Heronwater"];
    const tracks = await buildArtistMix(shuffleArray(pool).slice(0, 5).map((a) => `${a} треки`), 15);
    res.json(tracks);
  } catch (e) {
    res.status(500).json({ error: "Home failed" });
  }
});

app.get("/api/mood-playlists", async (req, res) => {
  try {
    const rawSeeds = (req.query.seeds || "").trim();
    const userArtists = rawSeeds ? rawSeeds.split(",").map((s) => s.trim()).filter((s) => s && s !== "Исполнитель") : new Array();

    const poolTiktok = ["Тёмный принц", "Kai Angel", "9mice", "Toxi$", "Friendly Thug 52 Ngg", "Платина", "Madk1d", "Unki", "Whole Lotta Swag"];
    const poolHype = ["Big Baby Tape", "Aarne", "Bushido Zho", "Heronwater", "Obladaet", "Kizaru", "Icegergert", "Alblak 52", "Feduk"];
    const poolEnergy = ["OG Buda", "Mayot", "Soda Luv", "Yanix", "Morgenshtern", "gone.fludd", "Lida", "CMH"];
    const poolChill = ["Скриптонит", "Saluki", "Markul", "Pharaoh", "Три дня дождя", "Macan", "Boulevard Depo", "Lizer"];

    let pickPersonal = userArtists.length > 0
      ? shuffleArray(userArtists).slice(0, 5).map((a) => `${a} треки`)
      : shuffleArray([...poolTiktok, ...poolChill]).slice(0, 5).map((a) => `${a} треки`);

    const [tiktokTracks, hypeTracks, energyTracks, chillTracks, personalTracks] = await Promise.all([
      buildArtistMix(shuffleArray(poolTiktok).slice(0, 5).map((a) => `${a} треки`), 15),
      buildArtistMix(shuffleArray(poolHype).slice(0, 5).map((a) => `${a} треки`), 15),
      buildArtistMix(shuffleArray(poolEnergy).slice(0, 5).map((a) => `${a} треки`), 15),
      buildArtistMix(shuffleArray(poolChill).slice(0, 5).map((a) => `${a} треки`), 15),
      buildArtistMix(pickPersonal, 15)
    ]);

    res.json([
      { id: "p1", title: "Микс для тебя", cover: personalTracks.at(0)?.thumbnail || "", tracks: personalTracks },
      { id: "p2", title: "Тренды TikTok", cover: tiktokTracks.at(0)?.thumbnail || "", tracks: tiktokTracks },
      { id: "p3", title: "Хайп недели", cover: hypeTracks.at(0)?.thumbnail || "", tracks: hypeTracks },
      { id: "p4", title: "Драйв и Энергия", cover: energyTracks.at(0)?.thumbnail || "", tracks: energyTracks },
      { id: "p5", title: "Ночной Чилл", cover: chillTracks.at(0)?.thumbnail || "", tracks: chillTracks }
    ]);
  } catch (e) {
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
      (Array.isArray(related) ? related : new Array()).forEach((item) => {
        if (item.videoId && item.videoId !== videoId && !isRemixOrGarbage(item.title)) {
          const thumbs = Array.isArray(item.thumbnails) ? item.thumbnails : new Array();
          combined.push({
            videoId: item.videoId,
            title: item.title || "Рекомендация",
            author: extractAuthors(item, "Похожий трек"),
            timestamp: "",
            thumbnail: thumbs.length > 0 ? thumbs[thumbs.length - 1].url : "",
          });
        }
      });
    } catch (e) {}

    if (combined.length < 6 && artist) {
      try {
        const vibeSongs = await ytmusic.searchSongs(`${artist} ${title} похожие треки`);
        formatSongs(vibeSongs, 12).forEach((v) => {
          if (v.videoId !== videoId && !combined.some((c) => c.videoId === v.videoId)) {
            combined.push(v);
          }
        });
      } catch (e) {}
    }
    res.json(shuffleArray(combined).slice(0, 12));
  } catch (e) {
    res.json(new Array());
  }
});

app.get("/api/lyrics/:videoId", async (req, res) => {
  try {
    const lyrics = await ytmusic.getLyrics(req.params.videoId);
    if (Array.isArray(lyrics) && lyrics.length > 0) res.json({ lyrics: lyrics.join("\n") });
    else if (typeof lyrics === "string" && lyrics.trim()) res.json({ lyrics });
    else res.json({ lyrics: "Текст для этого трека пока не добавлен." });
  } catch (e) {
    res.json({ lyrics: "Не удалось загрузить текст песни." });
  }
});

bot.command("start", async (ctx) => {
  const siteUrl = "https://my-musicbot-q0oo." + "onrender.com";
  await ctx.reply("*Твой личный Spotify готов!*\n\nНажми кнопку *«Открыть плеер»* слева внизу или открой сайт:", {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: [[{ text: "Открыть сайт плеера", url: siteUrl }]] }
  });
});

bot.catch((err) => console.error("Ошибка бота:", err));
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Сервер Spotify 10.0 (Pure Audio Stream) на порту ${PORT}`);
  bot.start();
});

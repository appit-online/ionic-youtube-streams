import {HTTP} from '@awesome-cordova-plugins/http/ngx';
import * as urllib from 'url';

const jsonClosingChars = /^[)\]}'\s]+/;

// tslint:disable-next-line:one-variable-per-declaration
const IOS_CLIENT_VERSION = '20.22.1',
  IOS_DEVICE_MODEL = 'iPhone17,2',
  IOS_USER_AGENT_VERSION = '18_5',
  IOS_OS_VERSION = '18.5.0.22F76';

// tslint:disable-next-line:one-variable-per-declaration
const ANDROID_CLIENT_VERSION = '20.26.35',
  ANDROID_OS_VERSION = '16',
  ANDROID_SDK_VERSION = '36';

// VisionOS client: needs no PO token / player script, URLs are playable in a browser/webview (no Range header needed)
// tslint:disable-next-line:one-variable-per-declaration
const VISIONOS_CLIENT_NAME = 'VISIONOS',
  VISIONOS_CLIENT_NAME_ID = '101',
  VISIONOS_CLIENT_VERSION = '1.02',
  VISIONOS_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  YOUTUBE_ORIGIN = 'https://www.youtube.com';

/**
 * Escape sequences for cutAfterJS
 * @param {string} start the character string the escape sequence
 * @param {string} end the character string to stop the escape seequence
 * @param {undefined|Regex} startPrefix a regex to check against the preceding 10 characters
 */
const ESCAPING_SEQUENZES = [
  // Strings
  { start: '"', end: '"' },
  { start: "'", end: "'" },
  { start: '`', end: '`' },
  // RegeEx
  { start: '/', end: '/', startPrefix: /(^|[[{:;,/])\s?$/ },
];

export interface InfoOptions {
  /** highest height of info.video (video only mp4/avc1), default 720 */
  maxVideoHeight?: number;
  /**
   * Only the small player request (~90 KB) instead of the whole watch page (~1.5 MB). Much lighter, e.g. for preloading.
   * info.response (suggestions) and player_response.endscreen / microformat are missing then, title and thumbnails are there.
   * Falls back to the normal way if the light one does not work.
   */
  light?: boolean;
  /**
   * Throw the error instead of returning undefined. The error has `unavailable = true` if the video can not be played at all
   * (private, deleted, blocked, ...) and `loginRequired = true` if YouTube wants a login (e.g. bot check, age limit).
   * Everything else (no network, ...) has neither, so a caller can retry those and skip the others.
   */
  throwOnError?: boolean;
}

/**
 * Best video only mp4 (avc1) up to maxHeight, 30 fps preferred over 60 fps (60 fps files are about twice as big).
 * If nothing is that small, the smallest one above maxHeight is returned instead, so there is always a result
 * as long as the video has any mp4/avc1 video format (null otherwise).
 * Video only: needs to be merged with an audio only format.
 */
export function pickVideoFormat(formats: any[], maxHeight = 720) {
  const all = (formats || []).filter((f: any) => {
    const mime: string = f.mimeType || '';
    return mime.indexOf('video/mp4') === 0 && /avc1/.test(mime) && !/mp4a/.test(mime);
  });
  const fits = all.filter((f: any) => (f.height || 0) <= maxHeight);
  if (fits.length) {
    // biggest that fits, 30 fps before 60 fps
    fits.sort((a: any, b: any) => ((b.height || 0) - (a.height || 0)) || ((a.fps || 0) - (b.fps || 0)) || ((b.bitrate || 0) - (a.bitrate || 0)));
    return fits[0];
  }
  // fallback: the smallest one above the limit
  all.sort((a: any, b: any) => ((a.height || 0) - (b.height || 0)) || ((a.fps || 0) - (b.fps || 0)) || ((b.bitrate || 0) - (a.bitrate || 0)));
  return all[0] || null;
}

// Visitor data stays valid for hours: one request per app run instead of one per song (every start waited for it).
// Module level: the service object is created anew for every info() call.
const VISITOR_TTL_MS = 60 * 60 * 1000;
let visitorCache: { value: string; at: number } | null = null;
let visitorPending: Promise<string> | null = null;

export class YTubeService {
  BASE_URL = 'https://www.youtube.com/watch';

  constructor(public httpClient: HTTP) {
  }

  findJSON(source: any, varName: any, body: any, left: any, right: any, prependJSON: any, tubeService: any) {
    const jsonStr = tubeService.between(body, left, right);
    if (!jsonStr) {
      throw Error(`Could not find ${varName} in ${source}`);
    }
    return tubeService.parseJSON(source, varName, tubeService.cutAfterJS(`${prependJSON}${jsonStr}`));
  };

  cutAfterJS(mixedJson: any){
    // Define the general open and closing tag
    // tslint:disable-next-line:one-variable-per-declaration
    let open, close;
    if (mixedJson[0] === '[') {
      open = '[';
      close = ']';
    } else if (mixedJson[0] === '{') {
      open = '{';
      close = '}';
    }

    if (!open) {
      throw new Error(`Can't cut unsupported JSON (need to begin with [ or { ) but got: ${mixedJson[0]}`);
    }

    // States if the loop is currently inside an escaped js object
    let isEscapedObject = null;

    // States if the current character is treated as escaped or not
    let isEscaped = false;

    // Current open brackets to be closed
    let counter = 0;

    let i;
    // Go through all characters from the start
    for (i = 0; i < mixedJson.length; i++) {
      // End of current escaped object
      if (!isEscaped && isEscapedObject !== null && mixedJson[i] === isEscapedObject.end) {
        isEscapedObject = null;
        continue;
        // Might be the start of a new escaped object
      } else if (!isEscaped && isEscapedObject === null) {
        for (const escaped of ESCAPING_SEQUENZES) {
          if (mixedJson[i] !== escaped.start) continue;
          // Test startPrefix against last 10 characters
          if (!escaped.startPrefix || mixedJson.substring(i - 10, i).match(escaped.startPrefix)) {
            isEscapedObject = escaped;
            break;
          }
        }
        // Continue if we found a new escaped object
        if (isEscapedObject !== null) {
          continue;
        }
      }

      // Toggle the isEscaped boolean for every backslash
      // Reset for every regular character
      isEscaped = mixedJson[i] === '\\' && !isEscaped;

      if (isEscapedObject !== null) continue;

      if (mixedJson[i] === open) {
        counter++;
      } else if (mixedJson[i] === close) {
        counter--;
      }

      // All brackets have been closed, thus end of JSON is reached
      if (counter === 0) {
        // Return the cut JSON
        return mixedJson.substring(0, i + 1);
      }
    }

    // We ran through the whole string and ended up with an unclosed bracket
    throw Error("Can't cut unsupported JSON (no matching closing bracket found)");
  };


  findPlayerResponse (source: any, info: any, tubeService: any) {
    // tslint:disable-next-line:variable-name
    const player_response = info && (
        (info.args && info.args.player_response) ||
        info.player_response || info.playerResponse || info.embedded_player_response);
    return tubeService.parseJSON(source, 'player_response', player_response);
  };

  getHTML5player(body: any) {
    const html5playerRes =
        /<script\s+src="([^"]+)"(?:\s+type="text\/javascript")?\s+name="player_ias\/base"\s*>|"jsUrl":"([^"]+)"/
            .exec(body);
    return html5playerRes ? html5playerRes[1] || html5playerRes[2] : null;
  };

  parseJSON (source: any, varName: any, json: any) {
    if (!json || typeof json === 'object') {
      return json;
    } else {
      try {
        json = json.replace(jsonClosingChars, '');
        return JSON.parse(json);
      } catch (err) {
        throw Error(`Error parsing ${varName} in ${source}: ${err}`);
      }
    }
  };

  async gotConfig(id: any, additional: any, info: any, tubeService: any, httpClient: any, options?: InfoOptions) {
    // primary: VisionOS client (full-length, browser playable urls)
    let formats: any[] = [];
    let hls = '';
    try {
      // sw.js_data gives reliably working visitor data; the watch page one is only a fallback
      let visitorData: any;
      try {
        visitorData = await tubeService.fetchVisitorData(httpClient);
      } catch (e) {
        visitorData = info && info.player_response && info.player_response.responseContext &&
            info.player_response.responseContext.visitorData;
      }
      const visionOsPlayerResponse = await tubeService.fetchVisionOsJsonPlayer(id, visitorData, tubeService, httpClient);
      formats = this.parseFormats(visionOsPlayerResponse).filter((f: any) => f.url);
      hls = (visionOsPlayerResponse && visionOsPlayerResponse.streamingData &&
          visionOsPlayerResponse.streamingData.hlsManifestUrl) || '';
    } catch (e) {
      formats = [];
    }

    // fallback: iOS/Android clients (urls get cut off after ~1 minute and need a Range header)
    if (!formats.length) {
      const [iosPlayerResponse, androidPlayerResponse] = await Promise.all([
        tubeService.fetchIosJsonPlayer(id, tubeService, httpClient),
        tubeService.fetchAndroidJsonPlayer(id, tubeService, httpClient),
      ]);
      formats = this.parseFormats(androidPlayerResponse).concat(this.parseFormats(iosPlayerResponse));
    }

    const result = this.buildInfo(info, formats, hls, options);
    result.audioHls = await this.fetchAudioHls(hls, httpClient);
    return result;
  }

  /**
   * Fills info with the picks (formats sorted, audio, video, hls) from the found formats.
   */
  buildInfo(info: any, formats: any[], hls: string, options?: InfoOptions) {
    // dedupe by itag, first one wins
    const byItag: { [itag: string]: any } = {};
    formats.forEach((f: any) => {
      if (!(f.itag in byItag)) byItag[f.itag] = f;
    });
    // consumers usually take formats[0]: put formats with audio first
    // (1. audio+video, 2. audio only mp4/aac, 3. other audio only, 4. video only)
    info.formats = this.sortFormats(Object.values(byItag));

    // convenience picks, so consumers do not need to guess with formats[0]
    // info.audio: best audio only (mp4/aac preferred, plays everywhere)
    // info.video: best video only mp4/avc1 up to maxVideoHeight (needs to be merged with info.audio)
    // info.hls:   hls manifest, one url with picture and sound (adaptive quality)
    info.audio = info.formats.find((f: any) => (f.mimeType || '').indexOf('audio/') === 0) || null;
    info.video = pickVideoFormat(info.formats, options && options.maxVideoHeight ? options.maxVideoHeight : 720);
    info.hls = hls;
    info.audioHls = '';

    // the urls are valid until then (ms since 1970), a cached info should not be used after that
    info.expiresAt = this.expiresAt(info.formats, hls);

    return info;
  }

  /**
   * Light variant of the info: only the small VisionOS player request, without the watch page.
   * Returns null if that does not work, then the normal way has to be used.
   */
  async lightInfo(id: any, tubeService: any, httpClient: any, options?: InfoOptions) {
    try {
      const visitorData = await tubeService.fetchVisitorData(httpClient);
      const response = await tubeService.fetchVisionOsJsonPlayer(id, visitorData, tubeService, httpClient);
      const formats = this.parseFormats(response).filter((f: any) => f.url);
      if (!formats.length) {
        return null;
      }
      const hls = (response && response.streamingData && response.streamingData.hlsManifestUrl) || '';
      const info: any = { page: 'light', player_response: response, response: '', html5player: '' };
      this.buildInfo(info, formats, hls, options);
      info.audioHls = await this.fetchAudioHls(hls, httpClient);
      return info;
    } catch (e) {
      // the video can not be played: no need to try again with the whole watch page
      if (e && ((e as any).unavailable || (e as any).loginRequired)) {
        throw e;
      }
      tubeService.resetVisitorData();
      return null;
    }
  }

  /**
   * The best audio only HLS playlist (AAC-LC) out of the HLS manifest. Empty if there is none.
   * For music streaming this is better than the progressive audio url: the player knows the real length, starts fast,
   * the end is reported correctly, and it works for long tracks (YouTube throttles / blocks big single requests).
   */
  async fetchAudioHls(masterUrl: string, httpClient: any): Promise<string> {
    if (!masterUrl) {
      return '';
    }
    try {
      const response = await httpClient.get(masterUrl, {}, { 'User-Agent': VISIONOS_USER_AGENT });
      const lines = String(response.data).split('\n');

      // group id -> codecs, from the variants that use the group
      const codecsOfGroup: { [group: string]: string } = {};
      lines.forEach((line: string) => {
        if (line.indexOf('#EXT-X-STREAM-INF') === 0) {
          const group = /AUDIO="([^"]+)"/.exec(line);
          const codecs = /CODECS="([^"]+)"/.exec(line);
          if (group && codecs) {
            codecsOfGroup[group[1]] = codecs[1];
          }
        }
      });

      const renditions = lines
          .filter((line: string) => line.indexOf('#EXT-X-MEDIA') === 0 && /TYPE=AUDIO/.test(line))
          .map((line: string) => ({
            group: (/GROUP-ID="([^"]+)"/.exec(line) || [])[1] || '',
            uri: (/URI="([^"]+)"/.exec(line) || [])[1] || '',
          }))
          .filter((rendition: any) => rendition.uri);

      // AAC-LC (mp4a.40.2) is the better quality (the other one is HE-AAC with a low bitrate)
      const best = renditions.filter((rendition: any) => /mp4a\.40\.2/.test(codecsOfGroup[rendition.group] || '')).pop() || renditions.pop();
      return best ? best.uri : '';
    } catch (e) {
      return '';
    }
  }

  expiresAt(formats: any[], hls: string): number {
    const sources = [hls].concat((formats || []).slice(0, 3).map((f: any) => f.url));
    for (const url of sources) {
      const match = /[?&/]expire[=/](\d{9,11})/.exec(url || '');
      if (match) {
        return parseInt(match[1], 10) * 1000;
      }
    }
    return Date.now() + 5 * 60 * 60 * 1000;
  }

  sortFormats(formats: any[]) {
    const rank = (f: any) => {
      const mime: string = f.mimeType || '';
      const audioOnly = mime.indexOf('audio/') === 0;
      const hasAudio = audioOnly || !!f.audioQuality || /mp4a|opus|vorbis/.test(mime);
      if (!audioOnly && hasAudio) return 0;
      if (audioOnly && mime.indexOf('audio/mp4') === 0) return 1;
      if (audioOnly) return 2;
      return 3;
    };
    return formats
        .map((f: any, i: number) => ({ f, i, r: rank(f) }))
        .sort((a: any, b: any) => (a.r - b.r) || (a.r >= 1 && a.r <= 2 ? (b.f.bitrate || 0) - (a.f.bitrate || 0) : 0) || (a.i - b.i))
        .map((x: any) => x.f);
  }

  async fetchVisitorData(httpClient: any) {
    const cached = visitorCache;
    if (cached && Date.now() - cached.at < VISITOR_TTL_MS) {
      return cached.value;
    }
    if (!visitorPending) {
      visitorPending = this.requestVisitorData(httpClient)
          .then((value: string) => {
            visitorCache = { value, at: Date.now() };
            return value;
          })
          .finally(() => { visitorPending = null; });
    }

    return visitorPending;
  }

  /** a fresh one is needed after a failed player request (blocked / expired visitor data) */
  resetVisitorData() {
    visitorCache = null;
  }

  private async requestVisitorData(httpClient: any): Promise<string> {
    const response = await httpClient.get(`${YOUTUBE_ORIGIN}/sw.js_data`, {}, {
      'User-Agent': VISIONOS_USER_AGENT,
    });
    const parsed = JSON.parse(String(response.data).replace(/^\)\]\}'\s*/, ''));
    const visitorData = parsed && parsed[0] && parsed[0][2] && parsed[0][2][0] && parsed[0][2][0][0] && parsed[0][2][0][0][13];
    if (!visitorData) throw Error('Could not get visitorData');
    return visitorData;
  }

  async fetchVisionOsJsonPlayer(videoId: any, visitorData: any, tubeService: any, httpClient: any) {
    const payload = {
      videoId,
      contentCheckOk: true,
      racyCheckOk: true,
      context: {
        client: {
          clientName: VISIONOS_CLIENT_NAME,
          clientVersion: VISIONOS_CLIENT_VERSION,
          deviceMake: 'Apple',
          deviceModel: 'RealityDevice17,1',
          osName: 'visionOS',
          osVersion: '26.5.23O471',
          userAgent: VISIONOS_USER_AGENT,
          hl: 'en',
          gl: 'US',
          utcOffsetMinutes: -240,
          visitorData,
        },
      },
    };

    const response = await httpClient.sendRequest(`${YOUTUBE_ORIGIN}/youtubei/v1/player?prettyPrint=false`, {
      method: 'post',
      serializer: 'json',
      data: payload,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': VISIONOS_USER_AGENT,
        'X-YouTube-Client-Name': VISIONOS_CLIENT_NAME_ID,
        'X-YouTube-Client-Version': VISIONOS_CLIENT_VERSION,
        'Origin': YOUTUBE_ORIGIN,
        'X-Goog-Visitor-Id': visitorData,
      }
    });
    let parsed: any;
    try {
      parsed = JSON.parse(response.data);
    } catch (e) {
      return {};
    }

    // the answer has to be parsed first, otherwise the playability status is not found
    const playErr = tubeService.playError(parsed);
    if (playErr) throw playErr;

    return parsed;
  };

  generateClientPlaybackNonce(length: any){
    const CPN_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    return Array.from({ length }, () => CPN_CHARS[Math.floor(Math.random() * CPN_CHARS.length)]).join('');
  };

  async fetchIosJsonPlayer(videoId :any, tubeService:any, httpClient: any) {
    const payload = {
      videoId,
      cpn: tubeService.generateClientPlaybackNonce(16),
      contentCheckOk: true,
      racyCheckOk: true,
      context: {
        client: {
          clientName: 'IOS',
          clientVersion: IOS_CLIENT_VERSION,
          deviceMake: 'Apple',
          deviceModel: IOS_DEVICE_MODEL,
          platform: 'MOBILE',
          osName: 'iOS',
          osVersion: IOS_OS_VERSION,
          hl: 'en',
          gl: 'US',
          utcOffsetMinutes: -240,
        },
        request: {
          internalExperimentFlags: [],
          useSsl: true,
        },
        user: {
          lockedSafetyMode: false,
        },
      },
    };

    const url = urllib.format({
      protocol: 'https',
      host: "youtubei.googleapis.com",
      pathname: "youtubei/v1/player",
      query: {
        id: videoId,
        prettyPrint: 'false',
        t: tubeService.generateClientPlaybackNonce(12),
      },
    });


    // request yt page
    const response = await httpClient.sendRequest(url, {
      method: 'post',
      serializer: 'json',
      data: payload,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `com.google.ios.youtube/${IOS_CLIENT_VERSION}(${
            IOS_DEVICE_MODEL
        }; U; CPU iOS ${IOS_USER_AGENT_VERSION} like Mac OS X; en_US)`,
        'X-Goog-Api-Format-Version': '2',
      }
    });
    const body: any = response.data;

    const playErr = tubeService.playError(body);
    if (playErr) throw playErr;

    try {
      return JSON.parse(body);
    }catch (e) {
      return {};
    }
  };

  async fetchAndroidJsonPlayer(videoId: any, tubeService: any, httpClient: any){
    const payload = {
      videoId,
      cpn: tubeService.generateClientPlaybackNonce(16),
      contentCheckOk: true,
      racyCheckOk: true,
      context: {
        client: {
          clientName: 'ANDROID',
          clientVersion: ANDROID_CLIENT_VERSION,
          platform: 'MOBILE',
          osName: 'Android',
          osVersion: ANDROID_OS_VERSION,
          androidSdkVersion: ANDROID_SDK_VERSION,
          hl: 'en',
          gl: 'US',
          utcOffsetMinutes: -240,
        },
        request: {
          internalExperimentFlags: [],
          useSsl: true,
        },
        user: {
          lockedSafetyMode: false,
        },
      },
    };

    const url = urllib.format({
      protocol: 'https',
      host: "youtubei.googleapis.com",
      pathname: "youtubei/v1/player",
      query: {
        id: videoId,
        prettyPrint: 'false',
        t: tubeService.generateClientPlaybackNonce(12),
      },
    });

    // request yt page
    const response = await httpClient.sendRequest(url, {
      method: 'post',
      serializer: 'json',
      data: payload,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `com.google.android.youtube/${ANDROID_CLIENT_VERSION
        } (Linux; U; Android ${ANDROID_OS_VERSION}; en_US) gzip`,
        'X-Goog-Api-Format-Version': '2',
      }
    });
    const body: any = response.data;

    const playErr = tubeService.playError(body);
    if (playErr) throw playErr;

    try {
      return JSON.parse(body);
    }catch (e) {
      return {};
    }
  };

  parseFormats(info: any) {
    let formats: any[] = [];
    if (info && info.streamingData) {
      if (info.streamingData.formats) {
        formats = formats.concat(info.streamingData.formats);
      }
      if (info.streamingData.adaptiveFormats) {
        formats = formats.concat(info.streamingData.adaptiveFormats);
      }
    }
    return formats;
  }


  /*
* Extract string inbetween another.
*/

  tryParseBetween = (body: any, left: any, right: any, prepend = '', append = '') => {
    try {
      const data = this.between(body, left, right);
      if (!data) return null;
      return JSON.parse(`${prepend}${data}${append}`);
    } catch (e) {
      return null;
    }
  };

  between(haystack: any, left: any, right: any) {
    let pos;
    if (left instanceof RegExp) {
      const match = haystack.match(left);
      if (!match) { return ''; }
      pos = match.index + match[0].length;
    } else {
      pos = haystack.indexOf(left);
      if (pos === -1) { return ''; }
      pos += left.length;
    }
    haystack = haystack.slice(pos);
    pos = haystack.indexOf(right);
    if (pos === -1) { return ''; }
    haystack = haystack.slice(0, pos);
    return haystack;
  }


  parallel(funcs: any, callback: any) {
    let funcsDone = 0;
    let errGiven = false;
    const results: any[] = [];
    const len = funcs.length;

    const checkDone = (index: any, err: any, result: any) => {
      if (errGiven) { return; }
      if (err) {
        errGiven = true;
        callback(err);
        return;
      }
      results[index] = result;
      if (++funcsDone === len) {
        callback(null, results);
      }
    };

    if (len > 0) {
      funcs.forEach((f: any, i: any) => { f(checkDone.bind(null, i)); });
    } else {
      callback(null, results);
    }
  }
  cutAfterJSON(mixedJson: any){
    let open;
    let close;
    if (mixedJson[0] === '[') {
      open = '[';
      close = ']';
    } else if (mixedJson[0] === '{') {
      open = '{';
      close = '}';
    }

    if (!open) {
      throw new Error(`Can't cut unsupported JSON (need to begin with [ or { ) but got: ${mixedJson[0]}`);
    }

    // States if the loop is currently in a string
    let isString = false;

    // Current open brackets to be closed
    let counter = 0;

    let i;
    for (i = 0; i < mixedJson.length; i++) {
      // Toggle the isString boolean when leaving/entering string
      if (mixedJson[i] === '"' && mixedJson[i - 1] !== '\\') {
        isString = !isString;
        continue;
      }
      if (isString) continue;

      if (mixedJson[i] === open) {
        counter++;
      } else if (mixedJson[i] === close) {
        counter--;
      }

      // All brackets have been closed, thus end of JSON is reached
      if (counter === 0) {
        // Return the cut JSON
        return mixedJson.substr(0, i + 1);
      }
    }

    // We ran through the whole string and ended up with an unclosed bracket
    throw Error("Can't cut unsupported JSON (no matching closing bracket found)");
  };

  playError(playerResponse: any) {
    const playability = playerResponse && playerResponse.playabilityStatus;
    if (!playability) return null;
    const make = (message: string, flag: 'unavailable' | 'loginRequired') => {
      const error: any = new Error(message);
      error[flag] = true;
      return error;
    };
    if (playability.status === 'ERROR') {
      return make(playability.reason || (playability.messages && playability.messages[0]) || 'This video is unavailable.', 'unavailable');
    }
    if (playability.status === 'LOGIN_REQUIRED') {
      return make(playability.reason || (playability.messages && playability.messages[0]) || 'Login required.', 'loginRequired');
    }
    if (playability.status === 'LIVE_STREAM_OFFLINE') {
      return make(playability.reason || 'The live stream is offline.', 'unavailable');
    }
    if (playability.status === 'UNPLAYABLE') {
      return make(playability.reason || 'This video is unavailable.', 'unavailable');
    }
    return null;
  };
}

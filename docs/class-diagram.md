# DRTV in English — Class Diagram

The extension is primarily organized as functional modules. In this diagram,
modules are shown as service-like classes (`<<module>>`) alongside the runtime
classes and data interfaces they use.

```mermaid
classDiagram
  direction LR

  namespace Content {
    class ContentController {
      <<module>>
      -state EpisodeState?
      +bootEpisode(episodeId)
      +teardownEpisode(reason)
      +applySelection(state, mode)
      +onPortEvent(event)
    }

    class EpisodeState {
      +episodeId string
      +video HTMLVideoElement
      +track TrackManager
      +menu MenuController
      +guard BufferGuard
      +port Port?
      +drSubsOn boolean
      +destroyed boolean
    }

    class TrackManager {
      -video HTMLVideoElement
      -track TextTrack?
      -existingCueKeys Map~hash, VTTCue[]~
      +ensureTrack() TextTrack
      +addCues(cues)
      +applyMode(mode)
      +setTopPosition(top)
      +clear()
    }

    class BufferGuard {
      -video HTMLVideoElement
      -onStatus function
      -starts number[]
      -startIndices Map~number, number[]~
      -ready Uint8Array
      -nextPending Int32Array
      -active boolean
      -autoPaused boolean
      -userPaused boolean
      -requiredRunwayS number
      -lastResumeAt number
      +setSchedule(starts)
      +markReady(cueStarts)
      +beginGate()
      +reset()
      +enable()
      +disable()
      +stop()
      +destroy()
    }

    class MenuController {
      <<interface>>
      +setSelection(mode)
      +setTopPosition(top)
      +dispatchDrClick() boolean
      +destroy()
    }

    class MenuOptions {
      <<interface>>
      +onPick(mode)
      +onTogglePosition(top)
      +initialTopPosition boolean
      +signal AbortSignal?
    }
  }

  namespace Background {
    class BackgroundServiceWorker {
      <<module>>
      -activeJobs Map~tabId, ActiveJob~
      +runJob(tabId, episodeId, playhead, send)
      +cancelJob(tabId)
      +waitForDanishPlaylist(tabId, signal, send)
    }

    class ActiveJob {
      +episodeId string
      +abort AbortController
      +playhead number
      +heartbeat Interval?
    }

    class VttSniffer {
      <<module>>
      +installVttSniffer()
      +setVttUrlForTab(tabId, url)
      +getSubsForTab(tabId) TabSubs?
      +deriveMasterUrl(subs) string?
      +chooseBestPlaylist(subs) string?
      +clearVttForTab(tabId)
    }

    class TabSubs {
      <<interface>>
      +masterUrl string?
      +playlists Set~string~
      +segments Set~string~
    }

    class PlaylistFetcher {
      <<module>>
      +pageFetch(tabId, url, signal) Promise~string~
      +fetchCuesFromPlaylist(tabId, url, signal) Promise~Cue[]~
      +parseM3u8Segments(body) string[]
    }

    class VttParser {
      <<module>>
      +parseVtt(raw) Cue[]
    }

    class MasterManifestParser {
      <<module>>
      +parseSubtitleTracks(text) SubtitleTrack[]
      +pickDanishTrack(tracks) SubtitleTrack?
    }

    class SubtitleTrack {
      <<interface>>
      +uri string
      +name string
      +language string
      +isDefault boolean
    }

    class TranslationPipeline {
      <<module>>
      +translateWithLLM(cues, config, options) Result
      +buildBatches(cues, batchSize, contextWindow) Batch[]
      +buildLibreTranslateBatches(cues, count, maxBytes) Batch[]
      +parseTranslations(raw, targetIndices) Map
    }

    class BatchQueue {
      <<internal>>
      -ranges BatchRange[]
      -counts Int32Array
      -maxEnds Float64Array
      +take(playhead) batchIndex?
    }

    class EncodedVttText {
      <<interface>>
      +text string
      +replacements VttReplacement[]
    }

    class VttReplacement {
      <<interface>>
      +marker string
      +placeholder string
      +source string
    }

    class VttText {
      <<module>>
      +encodeVttText(text, cueIndex, format) EncodedVttText
      +restoreVttText(translated, encoded) string?
    }

    class ProviderAdapters {
      <<module>>
      +callAnthropic(config, prompt, signal) Promise~string~
      +callOpenAIResponses(config, prompt, signal) Promise~string~
      +callChatCompletions(config, prompt, signal) Promise~string~
      +callLibreTranslate(config, indices, cues, signal) Promise~Map~
    }

    class TranslateLLMOptions {
      <<interface>>
      +onBatch(cues)
      +signal AbortSignal?
      +getPlayhead() number?
    }

    class TranslationCache {
      <<module>>
      -dbPromise Promise~IDBDatabase~?
      -createdAt index
      +getCachedCues(key) Promise~Cue[]?~
      +putCachedCues(key, cues) Promise~void~
      +getCacheStats() Promise~Stats~
      +clearCache() Promise~void~
      +sha256Hex(input) Promise~string~
    }

    class CacheEntry {
      <<interface>>
      +key string
      +episodeId string
      +sourceVttHash string
      +provider string
      +model string
      +endpoint string
      +cuesJson string
      +createdAt number
    }

    class CacheMetadata {
      <<interface>>
      +key string
      +bytes number
      +createdAt number
    }
  }

  namespace Shared {
    class Cue {
      <<interface>>
      +start number
      +end number
      +text string
    }

    class ProviderConfig {
      <<interface>>
      +provider Provider
      +endpoint string
      +apiKey string
      +model string
      +batchSize number
      +contextWindow number
      +maxParallel number
    }

    class ProviderPreset {
      <<interface>>
      +label string
      +endpoint string
      +model string
    }

    class PortMessage {
      <<union>>
      episode-active
      request-translate
      seek
      cancel
    }

    class PortEvent {
      <<union>>
      status
      schedule
      cues
      done
      error
      heartbeat
    }
  }

  class ProviderConfigStore {
    <<module>>
    +loadProviderConfig() Promise~ProviderConfig~
    +saveProviderConfig(config) Promise~void~
    +loadMaxParallel(provider, model, endpoint) Promise~number?~
    +saveMaxParallel(provider, model, endpoint, value)
  }

  class OptionsPage {
    <<module>>
    +init()
    +saveProviderConfig()
    +refreshCacheStats()
  }

  class DRPlayer {
    <<external>>
    +video HTMLVideoElement
    +subtitleButton HTMLElement
    +nativeTextTracks TextTrackList
  }

  class BrowserExtensionAPI {
    <<external>>
    +runtime Port
    +storage.local
    +tabs.sendMessage()
    +permissions.request()
  }

  class TranslationProvider {
    <<external>>
    +HTTP translation endpoint
  }

  ContentController --> EpisodeState : manages
  EpisodeState *-- TrackManager
  EpisodeState *-- BufferGuard
  EpisodeState o-- MenuController
  ContentController ..> MenuOptions : creates via attachMenu
  ContentController --> DRPlayer : observes and controls
  TrackManager --> Cue : adds as VTTCue
  BufferGuard --> Cue : schedules cue starts

  ContentController --> PortMessage : sends over runtime port
  ContentController <-- PortEvent : receives over runtime port
  BackgroundServiceWorker <-- PortMessage : receives
  BackgroundServiceWorker --> PortEvent : streams
  BackgroundServiceWorker *-- ActiveJob : one per active tab
  BackgroundServiceWorker --> BrowserExtensionAPI

  BackgroundServiceWorker --> VttSniffer : discovers subtitle URLs
  VttSniffer o-- TabSubs : stores per tab
  BackgroundServiceWorker --> MasterManifestParser : resolves Danish track
  MasterManifestParser --> SubtitleTrack
  BackgroundServiceWorker --> PlaylistFetcher : fetches playlist and segments
  PlaylistFetcher --> VttParser : parses VTT
  VttParser --> Cue

  BackgroundServiceWorker --> TranslationPipeline : translates cue batches
  TranslationPipeline --> VttText : protects WebVTT markup
  TranslationPipeline --> BatchQueue : prioritizes pending batches
  VttText --> EncodedVttText
  EncodedVttText *-- VttReplacement
  TranslationPipeline --> ProviderAdapters : calls provider-specific API
  TranslationPipeline --> TranslateLLMOptions
  TranslationPipeline --> ProviderConfig
  TranslationPipeline --> Cue
  ProviderAdapters --> TranslationProvider : HTTPS or local HTTP

  BackgroundServiceWorker --> TranslationCache : reads and writes completed cues
  TranslationCache --> CacheEntry
  TranslationCache --> CacheMetadata
  CacheEntry --> Cue : serialized cues

  OptionsPage --> ProviderConfigStore : reads and saves settings
  OptionsPage --> TranslationCache : cache stats and clear
  ProviderConfigStore --> ProviderConfig
  ProviderConfigStore --> ProviderPreset
  ProviderConfigStore --> BrowserExtensionAPI : chrome.storage.local
```

## Runtime flow

1. `ContentController` creates an `EpisodeState` for the current DR video,
   attaches the subtitle menu, and connects to the background service worker.
2. The background service worker uses `VttSniffer` and
   `MasterManifestParser` to find the full Danish subtitle track.
3. `PlaylistFetcher` retrieves the HLS playlist and segments; `VttParser`
   converts them to shared `Cue` records.
4. `TranslationPipeline` checks `TranslationCache`, calls the configured
   `ProviderAdapters`, and streams translated cue batches to the content script.
5. `TrackManager` adds translated cues as native video text-track cues, while
   `BufferGuard` holds playback when translated subtitle runway is insufficient.

## Sequence diagram

```mermaid
sequenceDiagram
  autonumber
  actor Viewer
  participant Content as Content script
  participant Video as DR video / TextTrack
  participant BG as Background service worker
  participant Sniffer as VTT sniffer
  participant Fetcher as Subtitle fetcher
  participant CDN as DR subtitle CDN
  participant Cache as IndexedDB cache
  participant Translator as Translation pipeline
  participant API as Configured translation provider

  Viewer->>Content: Select English
  Content->>Video: Enable English track
  Content->>Video: BufferGuard.beginGate()
  Content->>BG: request-translate(episodeId, playhead)
  BG->>BG: Cancel any previous job for this tab
  BG->>BG: Create ActiveJob and heartbeat
  BG-->>Content: status: waiting-for-vtt
  loop Until subtitle URLs appear or wait expires
    BG->>Sniffer: deriveMasterUrl(tabId)
    Sniffer-->>BG: master manifest URL (or none)
  end

  alt Master manifest URL available
    BG-->>Content: status: fetching-vtt
    BG->>Fetcher: fetch-url(master manifest)
    Fetcher->>CDN: GET master manifest
    CDN-->>Fetcher: HLS master manifest
    Fetcher-->>BG: manifest text
    BG->>BG: Parse tracks and select Danish dialogue
  else Master unavailable
    BG->>Sniffer: chooseBestPlaylist(tabId)
    Sniffer-->>BG: Best observed Danish playlist (or none)
  end

  alt Danish playlist found
    BG->>Fetcher: fetch-url(playlist)
    Fetcher->>CDN: GET subtitle playlist
    CDN-->>Fetcher: playlist with segment URIs
    Fetcher-->>BG: playlist text
    par Bounded segment requests
      BG->>Fetcher: fetch-url(segment)
      Fetcher->>CDN: GET VTT segment
      CDN-->>Fetcher: VTT segment
      Fetcher-->>BG: segment text
    and Additional segments (up to fetch concurrency limit)
      BG->>Fetcher: fetch-url(next segment)
      Fetcher->>CDN: GET VTT segment
      CDN-->>Fetcher: VTT segment
      Fetcher-->>BG: segment text
    end
    BG->>BG: Parse VTT, merge and deduplicate cues
    BG-->>Content: schedule(cue start times)
    BG->>BG: Load provider configuration and hash source cues
    BG->>Cache: getCachedCues(episode, source hash, provider, model, endpoint)

    alt Cached translation found
      Cache-->>BG: Cached cues
      BG-->>Content: cues(cached cues)
      Content->>Video: TrackManager.addCues(cues)
      Content->>Video: BufferGuard.markReady(cue starts)
      BG-->>Content: done(total)
      Content->>Video: BufferGuard.stop()
    else Cache miss
      Cache-->>BG: No cached cues
      BG-->>Content: status: translating
      loop Prioritized batches
        BG->>Translator: translate next batch
        Translator->>API: Provider request
        API-->>Translator: Translation response
        Translator->>Translator: Validate and map translations to cues
        Translator-->>BG: onBatch(translated cues)
        BG-->>Content: cues(batch)
        Content->>Video: TrackManager.addCues(batch)
        Content->>Video: BufferGuard.markReady(batch start times)
      end
      Translator-->>BG: Completion result
      opt All batches translated successfully
        BG->>Cache: putCachedCues(completed cues)
      end
      BG-->>Content: done(total)
      Content->>Video: BufferGuard.stop()
    end
  else No Danish playlist found
    BG-->>Content: error(message)
    Content->>Video: Disable BufferGuard and show error
  end

  opt Viewer cancels or navigates to another episode
    Viewer->>Content: Select Off or navigate
    Content->>BG: cancel / disconnect port
    BG->>BG: Abort active job and clear heartbeat
    BG--xFetcher: Abort pending subtitle fetches
    BG--xAPI: Abort pending provider request
  end
```

Each `fetch-url` request is relayed from the service worker through the
subtitle-fetcher content script, which performs the request in the DR page's
origin and returns the response text. The sequence shows two concurrent
segment requests for readability; the fetcher uses a bounded worker pool.

## Source map

- Content lifecycle and state: [`src/content/index.ts`](../src/content/index.ts)
- Native text-track management: [`src/content/track-injector.ts`](../src/content/track-injector.ts)
- Playback buffering: [`src/content/buffer-guard.ts`](../src/content/buffer-guard.ts)
- Subtitle menu contract: [`src/content/menu.ts`](../src/content/menu.ts)
- Background orchestration: [`src/background/index.ts`](../src/background/index.ts)
- Subtitle discovery and parsing: [`src/background/vtt-sniffer.ts`](../src/background/vtt-sniffer.ts), [`src/background/master-manifest.ts`](../src/background/master-manifest.ts), [`src/background/playlist.ts`](../src/background/playlist.ts), [`src/background/vtt-parser.ts`](../src/background/vtt-parser.ts)
- Translation providers and batching: [`src/background/translate-llm.ts`](../src/background/translate-llm.ts)
- WebVTT text placeholders: [`src/background/vtt-text.ts`](../src/background/vtt-text.ts)
- Translation cache: [`src/background/cache.ts`](../src/background/cache.ts)
- Shared contracts and settings: [`src/shared/types.ts`](../src/shared/types.ts), [`src/shared/storage.ts`](../src/shared/storage.ts)

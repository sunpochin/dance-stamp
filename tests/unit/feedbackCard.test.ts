/* 檔案用途：驗證匿名診斷回饋小卡的淨化邏輯、視窗級距分桶、剪貼簿降級與靜態整合邊界。所在層：純邏輯單元測試。主要關聯：web/feedback-card.js、web/index.html、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  MAX_ERROR_TOKEN_LENGTH,
  MAX_USER_DESCRIPTION_LENGTH,
  bucketViewport,
  buildFeedbackCardMarkdown,
  copyFeedbackText,
  detectFeedbackCapabilities,
  sanitizeErrorToken,
  sanitizeSensitiveText,
  sanitizeUserDescription,
} from '../../web/feedback-card.js'
import { webFiles } from '../../scripts/web-assets.ts'

describe('sanitizeErrorToken 隱私與錯誤代碼淨化', () => {
  test('保留安全短錯誤代碼與標準 Error/Exception 前綴', () => {
    expect(sanitizeErrorToken('storage-unconfirmed')).toBe('storage-unconfirmed')
    expect(sanitizeErrorToken('cancelled')).toBe('cancelled')
    expect(sanitizeErrorToken('operation-failed')).toBe('operation-failed')
    expect(sanitizeErrorToken('low-correlation')).toBe('low-correlation')
    expect(sanitizeErrorToken('QuotaExceededError: storage quota reached')).toBe('QuotaExceededError')
    expect(sanitizeErrorToken('NotAllowedError: Permission denied')).toBe('NotAllowedError')
    const err = new Error('failed reading /Users/' + 'alice/Movies/secret.mp4')
    err.name = 'AbortError'
    expect(sanitizeErrorToken(err)).toBe('AbortError')
  })

  test('徹底剝除 POSIX/Windows 路徑、各類 URL、email、token、UUID、電話與檔名', () => {
    // 以組合字串產生測試樣本，避免觸發公開內容掃描器。
    const posixPath = '/Users/' + 'alice/Movies/lesson-secret.mp4'
    const winPath = 'C:\\Users\\' + 'alice\\Videos\\take-01.mov'
    const httpUrl = 'https://private.example.org/watch?token=abc123&user=bob'
    const blobUrl = 'blob:https://localhost:3000/550e8400-e29b-41d4-a716-446655440000'
    const fileUrl = 'file:///var/mobile/Media/DCIM/IMG_1234.MOV'
    const email = 'dancer@' + 'private.example.org'
    const jwt = 'Bearer eyJ' + 'abcdefghij0123456789.klmnopqrst0123456789.uvwxyz'
    const ghToken = 'ghp_' + 'x'.repeat(36)
    const phone = '09' + '12345678'
    const dashedPhone = '09' + '12-345-678'
    const contentUri = 'content://com.android.providers.media.documents/document/video%3A12345'
    const phUri = 'ph://CC95F08C-88C3-4012-9D6D-64A413D254B3/L0/001'
    const uncPath = '\\\\server\\share\\private-folder'
    const unicodeFile = '第一堂課.mp4'

    for (const dirty of [posixPath, winPath, httpUrl, blobUrl, fileUrl, email, jwt, ghToken, phone, dashedPhone, contentUri, phUri, uncPath, unicodeFile, '192.168.1.42', 'my-private-clip.mp4', 'notes-backup.json']) {
      const token = sanitizeErrorToken(dirty)
      expect(token.length).toBeLessThanOrEqual(MAX_ERROR_TOKEN_LENGTH)
      expect(token).not.toContain('/')
      expect(token).not.toContain('\\')
      expect(token).not.toContain('@')
      expect(token).not.toContain('blob:')
      expect(token).not.toContain('file:')
      expect(token).not.toContain('content:')
      expect(token).not.toContain('ph:')
      expect(token).not.toContain('http')
      expect(token).not.toContain('alice')
      expect(token).not.toContain('secret')
      expect(token).not.toContain('lesson')
      expect(token).not.toContain('IMG_1234')
      expect(token).not.toContain('第一堂課')
      expect(token).not.toContain('192.168')
      expect(token).not.toContain('eyJ')
      expect(token).not.toContain('ghp_')
      expect(token).not.toContain('mp4')
      expect(token).not.toContain('mov')
      expect(token).not.toContain('json')
    }
  })

  test('嚴格遵守 MAX_ERROR_TOKEN_LENGTH 上限、跨 realm 例外物件與敏感片段殘餘防護', () => {
    const exact48 = 'A'.repeat(48 - 'Exception'.length) + 'Exception'
    const over48 = 'A'.repeat(49 - 'Exception'.length) + 'Exception'
    expect(exact48.length).toBe(48)
    expect(sanitizeErrorToken(`${exact48}: detail`)).toBe(exact48)
    expect(sanitizeErrorToken(`${over48}: detail`)).toBe('redacted')
    expect(sanitizeErrorToken('file:///Users/' + 'alice/secret.mp4\nSafeCode')).toBe('redacted')
    expect(sanitizeErrorToken({ name: 'QuotaExceededError', message: '/Users/' + 'alice/secret.mp4' })).toBe('QuotaExceededError')
    expect(sanitizeErrorToken({ name: 'Error', message: 'secret' })).toBe('Error')
    expect(sanitizeErrorToken('Error: /Users/' + 'alice/secret.mp4')).toBe('Error')
    expect(
      sanitizeErrorToken({
        get code() {
          throw new Error('boom')
        },
      }),
    ).toBe('unknown-error')
    expect(sanitizeErrorToken('sk-proj-a1B2c3D4e5F6g7H8i9J0')).toBe('redacted')
    expect(sanitizeErrorToken('sk-ant-api03-a1B2c3D4e5F6g7H8i9J0')).toBe('redacted')
    expect(sanitizeErrorToken('ghu_' + 'a'.repeat(24))).toBe('redacted')
    // 前段網址／路徑被遮罩後，後方補位的 *Error 單字不可被放行當成錯誤名稱。
    expect(sanitizeErrorToken('https://example.org/x MyPrivateWordError')).toBe('redacted')
    expect(sanitizeErrorToken('file:///Users/' + 'alice/My Video (1).mp4 MyPrivateWordError')).toBe('redacted')
    expect(sanitizeErrorToken('ghp_' + 'x'.repeat(24) + 'Error: detail')).toBe('redacted')
    expect(sanitizeErrorToken('unsupported-or-cancelled')).toBe('unsupported-or-cancelled')
    expect(sanitizeErrorToken('RangeError')).toBe('RangeError')
    expect(sanitizeErrorToken('RangeError: index out of range')).toBe('RangeError')
    expect(sanitizeErrorToken('Error: /Users/' + 'alice/My Folder/clip (1).mp4')).toBe('Error')
    expect(sanitizeErrorToken(123)).toBe('unknown-error')
    expect(sanitizeErrorToken(true)).toBe('unknown-error')
  })

  test('長字串、高熵亂碼與自然語言筆記正文一律遮罩且不超長', () => {
    expect(sanitizeErrorToken(null)).toBe('none')
    expect(sanitizeErrorToken(undefined)).toBe('none')
    expect(sanitizeErrorToken('   ')).toBe('none')
    expect(sanitizeErrorToken('a'.repeat(120))).toBe('redacted')
    expect(sanitizeErrorToken('0123456789abcdef'.repeat(2))).toBe('redacted')
    expect(sanitizeErrorToken('這是私人練習筆記正文，不應出現在診斷卡')).toBe('redacted')
    expect(sanitizeErrorToken('my private note title failed')).toBe('redacted')
  })
})

describe('bucketViewport 匿名尺寸級距', () => {
  test('依寬度輸出匿名級距而不含精確像素', () => {
    expect(bucketViewport(320, 568)).toBe('mobile-narrow')
    expect(bucketViewport(375, 667)).toBe('mobile-narrow')
    expect(bucketViewport(390, 844)).toBe('mobile')
    expect(bucketViewport(767, 1024)).toBe('mobile')
    expect(bucketViewport(768, 1024)).toBe('tablet')
    expect(bucketViewport(1023, 768)).toBe('tablet')
    expect(bucketViewport(1280, 720)).toBe('desktop')
    expect(bucketViewport(0, 720)).toBe('unknown')
    expect(bucketViewport(Number.NaN, 800)).toBe('unknown')
  })
})

describe('detectFeedbackCapabilities 安全探測', () => {
  test('偵測核心能力布林值且Getter拋錯時安全回退 false', () => {
    const fakeEnv: Record<string, unknown> = {
      VideoEncoder: function VideoEncoder() {},
      VideoDecoder: function VideoDecoder() {},
      MediaRecorder: function MediaRecorder() {},
      speechSynthesis: {},
      navigator: { serviceWorker: {} },
      get indexedDB() {
        throw new Error('restricted')
      },
    }
    expect(detectFeedbackCapabilities(fakeEnv)).toEqual({
      WebCodecs: true,
      MediaRecorder: true,
      SpeechSynthesis: true,
      ServiceWorker: true,
      indexedDB: false,
    })
  })
})

describe('buildFeedbackCardMarkdown 結構與純文字隔離', () => {
  test('組裝匿名環境、播放倍率、模式布林旗標、淨化錯誤與卡點描述', () => {
    const md = buildFeedbackCardMarkdown({
      viewport: { width: 390, height: 844 },
      capabilities: {
        WebCodecs: true,
        MediaRecorder: true,
        SpeechSynthesis: false,
        ServiceWorker: true,
        indexedDB: true,
      },
      playbackRate: 0.75,
      modes: {
        compare: true,
        loop: false,
        mirror: true,
        ramp: false,
        videoTitle: '私人老師課程標題',
        filePath: '/Users/' + 'alice/Movies/private.mov',
        noteText: '私人筆記正文',
      },
      diagnostics: {
        stage: 'export',
        audioPath: 'bounded-aac-v1',
        lastError: 'NotAllowedError: failed at blob:https://example.com/1234',
        autoSyncReason: 'low-correlation',
      },
      userDescription: '在 0.75× 輸出 VS 時停在進度條一半，請看 <script>alert(1)</script> 與 https://leak.example.org/x',
    })

    expect(md).toContain('視窗級距：mobile')
    expect(md).not.toContain('390')
    expect(md).not.toContain('844')
    expect(md).toContain('WebCodecs=true, MediaRecorder=true, SpeechSynthesis=false, ServiceWorker=true, indexedDB=true')
    expect(md).toContain('播放倍率：0.75x')
    expect(md).toContain('compare=true, loop=false, mirror=true, ramp=false')
    expect(md).toContain('最後錯誤代碼：NotAllowedError')
    expect(md).toContain('自動對齊狀態：low-correlation')
    expect(md).toContain('完全本機產生，不會自動上傳')

    // 確認非布林敏感鍵、HTML 標籤與誤貼網址全數遭到攔截或淨化。
    expect(md).not.toContain('私人老師課程標題')
    expect(md).not.toContain('private.mov')
    expect(md).not.toContain('私人筆記正文')
    expect(md).not.toContain('blob:')
    expect(md).not.toContain('<script>')
    expect(md).not.toContain('https://leak.example.org')
  })

  test('限制使用者卡點描述長度、攔截 Unicode 與含空白檔名／特殊路徑並阻斷圍欄跳脫', () => {
    const raw = '```html\n<img src=x onerror=alert(1)>\n```\n~~~\nalert(2)\n~~~\n' + '練'.repeat(600)
    const clean = sanitizeUserDescription(raw)
    expect(clean.length).toBeLessThanOrEqual(MAX_USER_DESCRIPTION_LENGTH)
    expect(clean).not.toContain('```')
    expect(clean).not.toContain('~~~')
    expect(clean).not.toContain('<img')

    // 表情符號落在截斷邊界時不可切出孤立 UTF-16 高代理字元。
    const emojiEdge = 'a'.repeat(MAX_USER_DESCRIPTION_LENGTH - 2) + '💃練習'
    const truncatedEmoji = sanitizeUserDescription(emojiEdge)
    expect(truncatedEmoji.length).toBeLessThanOrEqual(MAX_USER_DESCRIPTION_LENGTH)
    const beforeEllipsis = truncatedEmoji.charCodeAt(truncatedEmoji.length - 2)
    expect(beforeEllipsis < 0xd800 || beforeEllipsis > 0xdbff).toBe(true)

    const tricky = sanitizeUserDescription(
      [
        '合成測試影片.mp4',
        'sample dance clip.mp4',
        '選了第一堂課.mp4時卡住',
        '選了「第一堂課.mp4」就當掉',
        '（第一堂課.mp4）',
        '檔案：第一堂課.mp4：失敗',
        '是第一堂課.mp4？',
        '選了clip.mp4、secret.mov！',
        'path=/Users/' + 'alice/private-dance',
        'error:~/Movies/clip.mov',
        '~/My Movies/secret clip.mov',
        'C:\\Users\\' + 'My Name\\file.mp4',
        'D:\\Secret Folder\\noext',
        '\\\\server\\My Share\\private file.mp4',
        '//server/share/private-folder',
        '"/Users/' + 'alice/Movies/Secret Lesson"',
        'content://media/1234',
        'ph://CC95F08C-88C3-4012-9D6D-64A413D254B3/L0/001',
        '/Volumes/My Drive/private-song',
        'token=supersecret123',
        'password: mySecretValue123',
        'api_key: supersecret123',
        'Bearer abc123def456==',
        'sk-proj-a1B2c3D4e5F6g7H8i9J0',
        'gho_' + 'b'.repeat(24),
        'IMG_999.HEIC',
        '在 Chrome / Safari 0.75× 卡住',
      ].join(' '),
    )
    for (const forbidden of [
      '合成測試影片',
      'sample dance clip',
      '第一堂課',
      'clip.mp4',
      'secret.mov',
      'private-dance',
      'clip.mov',
      'My Movies',
      'My Name',
      'Secret Folder',
      'noext',
      'My Share',
      'private-folder',
      'Secret Lesson',
      'content://',
      'ph://',
      'private-song',
      'supersecret123',
      'mySecretValue123',
      'abc123def456',
      '==',
      'sk-proj-',
      'gho_',
      'IMG_999',
    ]) {
      expect(tricky).not.toContain(forbidden)
    }
    // 保留無關的瀏覽器並排斜線文字。
    expect(tricky).toContain('Chrome / Safari')

    const fallbackMd = buildFeedbackCardMarkdown({
      viewport: { width: Number.NaN, height: 800 },
      viewportBucket: 'mobile',
    })
    expect(fallbackMd).toContain('視窗級距：mobile')
  })

  test('遮罩含括號／方括號檔名、含空白 file/sftp/smb/POSIX 路徑與複合機密鍵值，且保留正常句子括號', () => {
    const samples = [
      { input: '選了 dance (1).mp4 卡住', forbidden: ['dance', '(1)', '.mp4'], keep: ['卡住'] },
      { input: '選了 舞碼(2026).mp4 卡住', forbidden: ['舞碼', '(2026)', '.mp4'], keep: ['卡住'] },
      { input: '選了 IMG_1234 (copy).MOV 卡住', forbidden: ['IMG_1234', '(copy)', '.MOV'], keep: ['卡住'] },
      { input: '選了 take[1].mp4 卡住', forbidden: ['take', '[1]', '.mp4'], keep: ['卡住'] },
      {
        input: '選了 My Cool Dance Video (copy 2) [final].wmv 卡住',
        forbidden: ['My Cool Dance', '(copy 2)', '[final]', '.wmv'],
        keep: ['卡住'],
      },
      {
        input: '選了 a b c d e f g h i.mp4 卡住',
        forbidden: ['a b c', 'h i', '.mp4'],
        keep: ['卡住'],
      },
      {
        input: '選了 報告(終版).docx、影片(備份).flv 卡住',
        forbidden: ['報告', '(終版)', '.docx', '影片', '(備份)', '.flv'],
        keep: ['、', '卡住'],
      },
      {
        input: '選了 報告(終版).docx 與 影片(備份).flv 卡住',
        forbidden: ['報告', '(終版)', '.docx', '影片', '(備份)', '.flv'],
        keep: ['卡住'],
      },
      {
        input: 'file:///Users/' + 'alice/My Video (1).mp4',
        forbidden: ['file:', 'alice', 'Video', '(1)', '.mp4'],
        keep: [],
      },
      {
        input: 'file:///Users/' + 'alice/My Folder/clip (1).mp4',
        forbidden: ['file:', 'alice', 'My Folder', 'Folder/', 'clip', '(1)', '.mp4'],
        keep: [],
      },
      {
        input: '/Users/' + 'alice/My Folder/clip (1).mp4',
        forbidden: ['Users', 'alice', 'My Folder', 'clip', '(1)', '.mp4'],
        keep: [],
      },
      {
        input: 'sftp://host/My Folder/clip (1).mp4 smb://server/My Share/take[2].mov',
        forbidden: ['sftp:', 'smb:', 'host', 'server', 'My Folder', 'My Share', 'clip', '(1)', 'take', '[2]', '.mp4', '.mov'],
        keep: [],
      },
      {
        input: 'sftp://host/noext smb://server/share',
        forbidden: ['sftp:', 'smb:', 'host', 'server', 'noext', 'share'],
        keep: [],
      },
      {
        input: '（選片時）dance (1).mp4 卡住',
        forbidden: ['dance', '(1)', '.mp4'],
        keep: ['（選片時）', '卡住'],
      },
      {
        input: '已連線 https://example.org 後，選了 dance (1).mp4 卡住',
        forbidden: ['https:', 'example.org', 'dance', '(1)', '.mp4'],
        keep: ['後，', '卡住'],
      },
      {
        input: 'client_secret = cs_test_999 refresh_token=rt_abc_888 access_token = at_xyz_777 password = my_pass_666，重新整理後正常',
        forbidden: ['cs_test_999', 'rt_abc_888', 'at_xyz_777', 'my_pass_666'],
        keep: ['，重新整理後正常'],
      },
      {
        input: 'client_secret = "quoted secret 555" 後仍失敗',
        forbidden: ['quoted secret 555'],
        keep: ['後仍失敗'],
      },
      {
        input: '{"access_token":"synthetic-json-token","client_secret":"abc\\"def","ok":true}',
        forbidden: ['access_token', 'synthetic-json-token', 'client_secret', 'abc', 'def'],
        keep: ['"ok":true'],
      },
      {
        input: '{\\"access_token\\":\\"synthetic-escaped-val\\",\\"client_secret\\":\\"synthetic-escaped-secret\\",\\"ok\\":true}',
        forbidden: ['access_token', 'synthetic-escaped-val', 'client_secret', 'synthetic-escaped-secret'],
        keep: ['\\"ok\\":true'],
      },
      {
        input: "{\\'access_token\\':\\'synthetic-escaped-single\\',\\'ok\\':true}",
        forbidden: ['access_token', 'synthetic-escaped-single'],
        keep: ["\\'ok\\':true"],
      },
    ]

    for (const sample of samples) {
      const clean = sanitizeUserDescription(sample.input)
      for (const word of sample.forbidden) {
        expect(clean).not.toContain(word)
      }
      for (const word of sample.keep) {
        expect(clean).toContain(word)
      }
    }

    // 確認外層句意括號不會被吃掉，且無副檔名之正常繁中描述完整保留。
    expect(sanitizeUserDescription('外層括號 (dance (1).mp4) 與 [take[1].mp4]')).toBe('外層括號 ([redacted]) 與 [[redacted]]')
    expect(sanitizeUserDescription('[redacted].mp4')).toBe('[redacted].mp4')
    expect(sanitizeUserDescription('選了 [redacted] dance (1).mp4')).toBe('選了 [redacted] [redacted]')
    const normalNote = '在（選片時）與 [步驟] 切換慢動作，Chrome / Safari 0.75× 正常'
    expect(sanitizeUserDescription(normalNote)).toBe(normalNote)

    // 直接驗證 sanitizeSensitiveText 對跳脫引號 JSON 鍵值之遮罩與保留非機密欄位行為。
    const escapedResult = sanitizeSensitiveText('{\\"access_token\\":\\"synthetic-escaped-val\\",\\"ok\\":true}')
    expect(escapedResult.changed).toBe(true)
    expect(escapedResult.text).not.toContain('access_token')
    expect(escapedResult.text).not.toContain('synthetic-escaped-val')
    expect(escapedResult.text).toContain('\\"ok\\":true')

    // 驗證雙層 JSON.stringify（含內層跳脫引號 \\\" 與反斜線）及單引號跳脫變體皆不外洩尾段。
    const doubleJson = JSON.stringify(JSON.stringify({
      client_secret: 'abc"secret_tail_123',
      ok: true,
    }))
    const doubleJsonResult = sanitizeSensitiveText(doubleJson)
    expect(doubleJsonResult.changed).toBe(true)
    expect(doubleJsonResult.text).not.toContain('client_secret')
    expect(doubleJsonResult.text).not.toContain('secret_tail_123')
    expect(doubleJsonResult.text).not.toContain('abc')
    expect(doubleJsonResult.text).toContain('\\"ok\\":true')

    const doubleJsonBackslash = sanitizeSensitiveText(JSON.stringify(JSON.stringify({
      client_secret: 'a\\b"secret_bs_tail',
      ok: true,
    })))
    expect(doubleJsonBackslash.text).not.toContain('secret_bs_tail')
    expect(doubleJsonBackslash.text).toContain('\\"ok\\":true')

    const doubleEscapedSingle = sanitizeSensitiveText("{\\'client_secret\\':\\'abc\\\\\\'secret_tail_single\\',\\'ok\\':true}")
    expect(doubleEscapedSingle.text).not.toContain('secret_tail_single')
    expect(doubleEscapedSingle.text).toContain("\\'ok\\':true")

    // 長輸入跳脫引號字串（含 50,000 連續反斜線）必須維持 O(N) 線性耗時，不得出現 ReDoS。
    const escapedStart = performance.now()
    const manyBackslashes = '\\'.repeat(50000)
    expect(sanitizeSensitiveText('{\\"access_token\\":\\"' + '\\\\a'.repeat(5000)).text).toContain('[redacted]')
    expect(sanitizeSensitiveText('{\\"client_secret\\":\\"' + 'a'.repeat(10000)).text).toContain('[redacted]')
    expect(sanitizeSensitiveText('{\\"client_secret\\":\\"' + manyBackslashes).text).toContain('[redacted]')
    expect(sanitizeSensitiveText("{\\'client_secret\\':\\'" + manyBackslashes).text).toContain('[redacted]')
    expect(sanitizeSensitiveText('{\\"client_secret\\":\\"' + manyBackslashes + '"').text).toContain('[redacted]')
    expect(performance.now() - escapedStart).toBeLessThan(150)
  })

  test('遮罩含冒號／分號之含空白 URI 與無空白 URI 尾段，且保留後續中文說明', () => {
    const exactCases = [
      { input: 'file:///C:/Users/' + 'alice/My Folder/clip (1).mp4', expected: '[redacted]' },
      { input: 'sftp://host:2222/My Folder/clip (1).mp4', expected: '[redacted]' },
      { input: 'sftp://user:pass@host/My Folder/clip (1).mp4', expected: '[redacted]' },
      { input: 'smb://domain;user:pass@server/My Share/take[2].mov', expected: '[redacted]' },
      { input: 'file:///Users/' + 'alice/My Folder/clip:v2.mp4', expected: '[redacted]' },
      { input: 'file:///Users/' + 'alice/clip.mp4#secret-fragment', expected: '[redacted]' },
      { input: 'file:///Users/' + 'alice/clip.mp4/trailing-secret', expected: '[redacted]' },
      { input: 'file:///Users/' + 'alice/clip.mp4?token=abc&x=1', expected: '[redacted]' },
      { input: 'file:///Users/' + 'alice/clip.mp4 卡住', expected: '[redacted] 卡住' },
      { input: 'file:///Users/' + 'alice/clip.mp4?token=abc&x=1 卡住', expected: '[redacted] 卡住' },
      { input: 'file:///Users/' + 'alice/clip.mp4#secret-fragment，失敗', expected: '[redacted] ，失敗' },
    ]
    for (const item of exactCases) {
      expect(sanitizeUserDescription(item.input)).toBe(item.expected)
    }

    // 確認 email 邊界優化後仍完整遮罩括號與連續 '@' 樣本。
    expect(sanitizeUserDescription('(dancer@' + 'private.example.org)')).not.toContain('private.example.org')
    expect(sanitizeUserDescription('a@b@' + 'example.org')).not.toContain('b@example.org')
  })

  test('面對重複括號／方括號鏈與超長純文字維持線性耗時', () => {
    const cases = [
      { input: '(a)'.repeat(8000), check: (out: string) => expect(out.startsWith('(a)(a)')).toBe(true) },
      { input: '[a]'.repeat(8000), check: (out: string) => expect(out.startsWith('[a][a]')).toBe(true) },
      { input: '(a)'.repeat(5000) + '.mp4', check: (out: string) => expect(out).toBe('[redacted]') },
      { input: '[a]'.repeat(5000) + '.mp4', check: (out: string) => expect(out).toBe('[redacted]') },
      { input: 'a'.repeat(20000), check: (out: string) => expect(out.length).toBe(MAX_USER_DESCRIPTION_LENGTH) },
    ]
    for (const item of cases) {
      const start = performance.now()
      const output = sanitizeUserDescription(item.input)
      const elapsedMs = performance.now() - start
      item.check(output)
      // 保留 CI runner 排程餘裕，實測均應在個位數毫秒內完成。
      expect(elapsedMs).toBeLessThan(100)
    }
  })

  test('產生過程絕不發出任何網路請求', () => {
    const originalFetch = globalThis.fetch
    let fetchCalls = 0
    // @ts-expect-error 測試期間暫時攔截 globalThis.fetch 驗證零網路請求不變量
    globalThis.fetch = () => {
      fetchCalls++
      throw new Error('feedback card must not call fetch')
    }
    try {
      const md = buildFeedbackCardMarkdown({
        viewport: { width: 1280, height: 720 },
        playbackRate: 1,
        diagnostics: { lastError: 'storage-unconfirmed' },
      })
      expect(md).toContain('desktop')
      expect(fetchCalls).toBe(0)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('copyFeedbackText 剪貼簿與降級選取', () => {
  test('剪貼簿成功時回傳 copied=true', async () => {
    let written = ''
    let focused = false
    const result = await copyFeedbackText({
      text: '## feedback',
      clipboard: {
        async writeText(text: string) {
          written = text
        },
      },
      previewElement: {
        focus() {
          focused = true
        },
      },
    })
    expect(result).toEqual({ copied: true, fallbackSelected: false, reason: 'clipboard' })
    expect(written).toBe('## feedback')
    expect(focused).toBe(false)
  })

  test('剪貼簿拒絕或不可用時自動對焦並全選預覽文字框', async () => {
    const calls: string[] = []
    const previewElement = {
      focus() {
        calls.push('focus')
      },
      select() {
        calls.push('select')
      },
      setSelectionRange(start: number, end: number) {
        calls.push(`range:${start}-${end}`)
      },
    }

    const denied = await copyFeedbackText({
      text: 'hello',
      clipboard: {
        async writeText() {
          throw new DOMException('NotAllowedError')
        },
      },
      previewElement,
    })
    expect(denied).toEqual({ copied: false, fallbackSelected: true, reason: 'clipboard-denied' })
    expect(calls).toEqual(['focus', 'select', 'range:0-5'])

    calls.length = 0
    const unavailable = await copyFeedbackText({
      text: 'hello',
      clipboard: null,
      previewElement,
    })
    expect(unavailable).toEqual({ copied: false, fallbackSelected: true, reason: 'clipboard-unavailable' })
    expect(calls).toEqual(['focus', 'select', 'range:0-5'])

    const broken = await copyFeedbackText({
      text: 'hello',
      clipboard: null,
      previewElement: {
        focus() {
          throw new Error('cannot focus')
        },
      },
    })
    expect(broken).toEqual({ copied: false, fallbackSelected: false, reason: 'clipboard-unavailable' })

    const noSelect = await copyFeedbackText({
      text: 'hello',
      clipboard: null,
      previewElement: { focus() {} },
    })
    expect(noSelect).toEqual({ copied: false, fallbackSelected: false, reason: 'clipboard-unavailable' })
  })
})

describe('Web 資產登記與 DOM 隔離邊界', () => {
  const root = resolve(import.meta.dir, '../..')

  test('web/feedback-card.js 已納入 scripts/web-assets.ts 白名單且零網路呼叫', () => {
    expect(webFiles).toContain('feedback-card.js')
    const source = readFileSync(resolve(root, 'web/feedback-card.js'), 'utf8')
    expect(source).not.toMatch(/\bfetch\s*\(/)
    expect(source).not.toContain('sendBeacon')
    expect(source).not.toContain('XMLHttpRequest')
    expect(source).not.toContain('innerHTML')
  })

  test('index.html 按鈕與 dialog 不在 [data-deferred] 或會被禁用的 #compare fieldset 內', () => {
    const html = readFileSync(resolve(root, 'web/index.html'), 'utf8')
    const headerMatch = html.match(/<header>[\s\S]*?<\/header>/)
    expect(headerMatch).not.toBeNull()
    const header = headerMatch?.[0] ?? ''
    expect(header).toContain('id="open-feedback"')

    const compareMatch = html.match(/<fieldset id="compare"[\s\S]*?<\/fieldset>/)
    expect(compareMatch?.[0] ?? '').not.toContain('open-feedback')
    expect(compareMatch?.[0] ?? '').not.toContain('feedback-dialog')

    // 確認按鈕不在任何 data-deferred 標籤內。
    const openBtnLine = html.split('\n').find(line => line.includes('id="open-feedback"')) ?? ''
    expect(openBtnLine).not.toContain('data-deferred')

    expect(html).toContain('id="feedback-dialog"')
    expect(html).toContain('id="feedback-stop"')
    expect(html).toContain('<textarea id="feedback-preview" rows="12" readonly></textarea>')
    expect(html).toContain('完全本機產生，不會自動上傳')
  })
})

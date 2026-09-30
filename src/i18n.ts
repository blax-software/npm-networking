// Strings the WS client shows itself (connection toasts, request errors), in the
// shape @blax-software/i18n merges: `{ [locale]: messages }`. package.json points
// its "blax-i18n" field here, so an app built with `blax-i18n --packages auto`
// gets these keys without defining them; any app string with the same key wins.
// The client reads them through `translate` (see `_t()` in ws.ts) and falls back
// to the English literal when a key is missing.
export default {
  en: {
    websocket: {
      connectionlost: 'Connection lost. Reconnecting…',
      connectionrestored: 'Connection restored',
      requesttimeout: 'The server did not answer in time.',
      requestlost: 'The connection was lost before the server answered.'
    }
  },
  tr: {
    websocket: {
      connectionlost: 'Bağlantı kesildi. Yeniden bağlanılıyor…',
      connectionrestored: 'Bağlantı yeniden kuruldu',
      requesttimeout: 'Sunucu zamanında yanıt vermedi.',
      requestlost: 'Sunucu yanıt vermeden bağlantı kesildi.'
    }
  },
  de: {
    websocket: {
      connectionlost: 'Verbindung unterbrochen. Verbinde neu…',
      connectionrestored: 'Verbindung wiederhergestellt',
      requesttimeout: 'Der Server hat nicht rechtzeitig geantwortet.',
      requestlost: 'Die Verbindung brach ab, bevor der Server geantwortet hat.'
    }
  },
  es: {
    websocket: {
      connectionlost: 'Conexión perdida. Reconectando…',
      connectionrestored: 'Conexión restablecida',
      requesttimeout: 'El servidor no respondió a tiempo.',
      requestlost: 'Se perdió la conexión antes de que el servidor respondiera.'
    }
  },
  uk: {
    websocket: {
      connectionlost: 'Зʼєднання втрачено. Перепідключення…',
      connectionrestored: 'Зʼєднання відновлено',
      requesttimeout: 'Сервер не відповів вчасно.',
      requestlost: 'Зʼєднання обірвалося до того, як сервер відповів.'
    }
  },
  ja: {
    websocket: {
      connectionlost: '接続が切れました。再接続しています…',
      connectionrestored: '接続が復旧しました',
      requesttimeout: 'サーバーが時間内に応答しませんでした。',
      requestlost: 'サーバーの応答前に接続が切れました。'
    }
  },
  pl: {
    websocket: {
      connectionlost: 'Utracono połączenie. Ponowne łączenie…',
      connectionrestored: 'Połączenie przywrócone',
      requesttimeout: 'Serwer nie odpowiedział na czas.',
      requestlost: 'Połączenie zostało przerwane, zanim serwer odpowiedział.'
    }
  },
  nl: {
    websocket: {
      connectionlost: 'Verbinding verbroken. Opnieuw verbinden…',
      connectionrestored: 'Verbinding hersteld',
      requesttimeout: 'De server antwoordde niet op tijd.',
      requestlost: 'De verbinding viel weg voordat de server antwoordde.'
    }
  },
  fr: {
    websocket: {
      connectionlost: 'Connexion perdue. Reconnexion…',
      connectionrestored: 'Connexion rétablie',
      requesttimeout: 'Le serveur n’a pas répondu à temps.',
      requestlost: 'La connexion a été perdue avant la réponse du serveur.'
    }
  },
  it: {
    websocket: {
      connectionlost: 'Connessione persa. Riconnessione…',
      connectionrestored: 'Connessione ripristinata',
      requesttimeout: 'Il server non ha risposto in tempo.',
      requestlost: 'La connessione si è interrotta prima della risposta del server.'
    }
  }
}

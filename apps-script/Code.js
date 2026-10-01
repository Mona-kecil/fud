function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === "syncEmails") ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger("syncEmails").timeBased().everyMinutes(1).create();
}

function syncEmails() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return;
  let properties;
  let sentIds;
  let cursor;
  try {
    properties = PropertiesService.getScriptProperties();
    const endpoint = properties.getProperty("FUD_ENDPOINT");
    const secret = properties.getProperty("FUD_SECRET");
    const filter = properties.getProperty("GMAIL_QUERY");
    if (!endpoint || !secret || !filter)
      throw new Error("Set FUD_ENDPOINT, FUD_SECRET, and GMAIL_QUERY");

    const savedCursor = properties.getProperty("SYNC_CURSOR");
    cursor = savedCursor === null ? Date.now() - 24 * 60 * 60 * 1000 : Number(savedCursor);
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error("Invalid Sync Cursor");
    sentIds = JSON.parse(properties.getProperty("FUD_SENT_IDS") || "{}");
    const overlapBound = Math.max(0, cursor - 10 * 60 * 1000);
    const query = "(" + filter + ") after:" + Math.floor(overlapBound / 1000);
    const messages = [];
    let pageToken;
    do {
      const page = Gmail.Users.Messages.list("me", {
        q: query,
        maxResults: 100,
        pageToken: pageToken,
      });
      (page.messages || []).forEach(function (entry) {
        if (Object.prototype.hasOwnProperty.call(sentIds, entry.id)) return;
        const message = Gmail.Users.Messages.get("me", entry.id, { format: "full" });
        const receivedAt = Number(message.internalDate);
        if (receivedAt > overlapBound) messages.push({ message: message, receivedAt: receivedAt });
      });
      pageToken = page.nextPageToken;
    } while (pageToken);
    messages.sort(function (a, b) {
      return a.receivedAt - b.receivedAt;
    });
    for (const entry of messages) {
      const message = entry.message;
      if (Object.prototype.hasOwnProperty.call(sentIds, message.id)) continue;
      const response = UrlFetchApp.fetch(endpoint, {
        method: "post",
        contentType: "application/json",
        headers: { Authorization: "Bearer " + secret },
        payload: postBody(message),
        muteHttpExceptions: true,
        followRedirects: false,
      });
      const status = response.getResponseCode();
      if (status !== 202 && status !== 400 && status !== 413) return;
      if (status !== 202) console.warn("Skipping email", message.id, "HTTP", status);
      // Save handled ids before the cursor so a later error cannot cause repeat sends.
      sentIds[message.id] = entry.receivedAt;
      cursor = Math.max(cursor, entry.receivedAt);
      saveSentIds(properties, sentIds, cursor);
      properties.setProperty("SYNC_CURSOR", String(cursor));
    }
  } finally {
    try {
      if (sentIds) {
        saveSentIds(properties, sentIds, cursor);
      }
    } finally {
      lock.releaseLock();
    }
  }
}

function saveSentIds(properties, sentIds, cursor) {
  const overlapBound = Math.max(0, cursor - 10 * 60 * 1000);
  Object.keys(sentIds).forEach(function (id) {
    if (sentIds[id] < overlapBound) delete sentIds[id];
  });
  // Prune each write too, so a first run's 24-hour backlog does not fill the property.
  properties.setProperty("FUD_SENT_IDS", JSON.stringify(sentIds));
}

function header(part, name) {
  const match = (part.headers || []).find(function (entry) {
    return entry.name.toLowerCase() === name.toLowerCase();
  });
  return match ? match.value : "";
}

function postBody(message) {
  const payload = {
    gmailMessageId: message.id,
    from: header(message.payload, "From"),
    subject: header(message.payload, "Subject"),
    receivedAt: Number(message.internalDate),
  };
  function walk(part) {
    if (part.filename || (part.body && part.body.attachmentId)) return;
    const key =
      part.mimeType === "text/plain" ? "text" : part.mimeType === "text/html" ? "html" : null;
    if (key && payload[key] === undefined && part.body && part.body.data !== undefined) {
      const charset = /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(
        header(part, "Content-Type"),
      );
      const bytes =
        typeof part.body.data === "string"
          ? Utilities.base64DecodeWebSafe(part.body.data)
          : part.body.data;
      payload[key] = Utilities.newBlob(bytes).getDataAsString(
        charset ? charset[1] || charset[2] || charset[3] : "UTF-8",
      );
    }
    (part.parts || []).forEach(walk);
  }
  walk(message.payload);
  const limit = 250 * 1024;
  function size() {
    return Utilities.newBlob(JSON.stringify(payload)).getBytes().length;
  }
  if (size() > limit) {
    if (payload.html !== undefined) {
      delete payload.html;
      console.warn("Dropped HTML from email", message.id, "to fit 250 KiB");
    }
    if (size() > limit && payload.text !== undefined) {
      const text = payload.text;
      let low = 0;
      let high = text.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        payload.text = text.slice(0, middle);
        if (size() <= limit) low = middle;
        else high = middle - 1;
      }
      // Do not cut a Unicode character between its two UTF-16 code units.
      if (low > 0 && /[\uD800-\uDBFF]/.test(text[low - 1])) low--;
      payload.text = text.slice(0, low);
      console.warn("Cut text from email", message.id, "to fit 250 KiB");
    }
  }
  return JSON.stringify(payload);
}

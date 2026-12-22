export type SlackPost = {
  token: string;
  channel: string;
  filename: string;
  title: string;
  pdf: Buffer;
  comment: string;
  fetchFn?: typeof fetch;
};

type SlackOk = {
  ok: boolean;
  error?: string;
  upload_url?: string;
  file_id?: string;
};

export async function postReportToSlack(input: SlackPost): Promise<{ fileId: string }> {
  const fetchFn = input.fetchFn ?? fetch;
  const upload = await slackForm(fetchFn, input.token, "files.getUploadURLExternal", {
    filename: input.filename,
    length: String(input.pdf.length),
  });
  if (!upload.upload_url || !upload.file_id) {
    throw new Error("Slack files.getUploadURLExternal did not return an upload URL.");
  }
  const body = new Uint8Array(input.pdf);
  const uploaded = await fetchFn(upload.upload_url, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body,
  });
  if (!uploaded.ok) {
    throw new Error(`Slack file upload failed with HTTP ${uploaded.status}.`);
  }
  await slackJson(fetchFn, input.token, "files.completeUploadExternal", {
    files: [{ id: upload.file_id, title: input.title }],
    channel_id: input.channel,
    initial_comment: input.comment,
  });
  return { fileId: upload.file_id };
}

async function slackForm(
  fetchFn: typeof fetch,
  token: string,
  method: string,
  fields: Record<string, string>,
): Promise<SlackOk> {
  const response = await fetchFn(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(fields),
  });
  return readSlack(response, method);
}

async function slackJson(
  fetchFn: typeof fetch,
  token: string,
  method: string,
  body: unknown,
): Promise<SlackOk> {
  const response = await fetchFn(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
  });
  return readSlack(response, method);
}

async function readSlack(response: Response, method: string): Promise<SlackOk> {
  const payload = (await response.json()) as SlackOk;
  if (!response.ok || !payload.ok) {
    throw new Error(`Slack ${method} failed: ${payload.error ?? response.status}.`);
  }
  return payload;
}

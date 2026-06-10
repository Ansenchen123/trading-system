export async function requestJson(baseUrl, pathname, options = {}) {
  const response = await fetch(new URL(pathname, baseUrl), {
    headers: {
      'content-type': 'application/json',
      ...(options.headers ?? {}),
    },
    ...options,
  });

  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(`Broker service request failed (${response.status}): ${JSON.stringify(payload)}`);
  }
  return payload;
}

export async function getAccountState(baseUrl) {
  return requestJson(baseUrl, '/v1/account');
}

export async function getPositions(baseUrl) {
  return requestJson(baseUrl, '/v1/positions');
}

export async function executeDecision(baseUrl, decision) {
  return requestJson(baseUrl, '/v1/decisions/execute', {
    method: 'POST',
    body: JSON.stringify(decision),
  });
}

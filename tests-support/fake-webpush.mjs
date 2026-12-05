/* Подделка web-push: копит отправленное, на endpoint с «dead» отвечает 410. */

export const pushes = [];

const webpush = {
  setVapidDetails() {},
  async sendNotification(subscription, payload) {
    const endpoint = String(subscription?.endpoint ?? "");
    if (endpoint.includes("dead")) {
      const e = new Error("подписка мертва");
      e.statusCode = 410;
      throw e;
    }
    pushes.push({ endpoint, payload: JSON.parse(payload) });
  },
};

export default webpush;

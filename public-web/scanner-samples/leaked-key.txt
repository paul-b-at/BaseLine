// Shop configuration.
export const config = {
  port: Number(process.env.PORT ?? 3000),
  allowedOrigins: ["http://localhost:5173"],
  // Demo-only fake key with a made-up prefix. It is not a real credential.
  paymentApiKey: "lsk_live_9f8A2kQ7xT4mN1pR6vB3cY5z",
};

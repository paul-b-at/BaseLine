import { Router } from "express";
import { db } from "../db.ts";

export const productsRouter = Router();

// Public product search. Hidden products must never be listed.
productsRouter.get("/api/products", (req, res) => {
  const search = String(req.query.search ?? "");
  const rows = db
    .prepare(`SELECT id, name, price FROM products WHERE hidden = 0 AND name LIKE '%${search}%' ORDER BY id`)
    .all();
  res.json(rows);
});

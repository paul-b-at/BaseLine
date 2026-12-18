import { Router } from "express";
import { db } from "../db.ts";

export const adminRouter = Router();

// Back-office endpoints for staff.
adminRouter.get("/api/admin/users", (_req, res) => {
  res.json(db.prepare("SELECT id, email, role FROM users ORDER BY id").all());
});

adminRouter.delete("/api/admin/products/:id", (req, res) => {
  db.prepare("DELETE FROM products WHERE id = ?").run(Number(req.params.id));
  res.status(204).end();
});

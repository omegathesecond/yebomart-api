import multer from 'multer';
import { RequestHandler } from 'express';
import { ApiResponse } from '@utils/ApiResponse';
const upload = multer({
  storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => ['image/jpeg','image/png','image/webp'].includes(file.mimetype)
    ? cb(null, true) : cb(new Error('Choose a JPG, PNG or WebP photo.')),
}).single('file');
export const parseProductPhoto: RequestHandler = (req, res, next) => upload(req, res, error => {
  if (error) { ApiResponse.badRequest(res, error.code === 'LIMIT_FILE_SIZE' ? 'Choose a photo smaller than 5 MB.' : 'Choose one JPG, PNG or WebP photo smaller than 5 MB.'); return; }
  if (!req.file) { ApiResponse.badRequest(res, 'Choose a product photo.'); return; }
  next();
});

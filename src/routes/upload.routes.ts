import { Router } from 'express';
import { parseProductPhoto } from '../middleware/product-photo.middleware';
import { uploadImage } from '../controllers/upload.controller';
import { managerAuth as authenticateToken } from '../middleware/auth.middleware';

const router = Router();

// POST /api/upload - Upload an image
router.post('/', authenticateToken, parseProductPhoto, uploadImage);

export default router;

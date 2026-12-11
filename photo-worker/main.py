"""Private, deterministic product cutouts. No generated packaging or label edits."""
import io
import os
from functools import lru_cache
from PIL import Image, ImageOps
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from google.cloud import storage
from rembg import new_session, remove

Image.MAX_IMAGE_PIXELS = 25_000_000
app = FastAPI()

class PhotoValidationError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code

@lru_cache(maxsize=1)
def session():
    return new_session('u2net', providers=['CPUExecutionProvider'])

class Cutout(BaseModel):
    input_key: str = Field(pattern=r'^captures/[a-zA-Z0-9_-]{1,100}/[a-zA-Z0-9_-]{1,100}/original\.(jpg|png|webp)$')
    output_key: str = Field(pattern=r'^captures/[a-zA-Z0-9_-]{1,100}/[a-zA-Z0-9_-]{1,100}/cutout\.png$')


def product_cutout(data: bytes) -> bytes:
    if not data or len(data) > 6 * 1024 * 1024:
        raise PhotoValidationError('invalid_size', 'Use a photo smaller than 6 MB')
    with Image.open(io.BytesIO(data)) as source:
        if source.width * source.height > 25_000_000:
            raise PhotoValidationError('invalid_dimensions', 'Photo dimensions are too large')
        image = ImageOps.exif_transpose(source).convert('RGB')
        image.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
        result = remove(image, session=session(), post_process_mask=True).convert('RGBA')
    alpha = result.getchannel('A')
    box = alpha.point(lambda p: 255 if p >= 32 else 0).getbbox()
    if not box or (box[2]-box[0])*(box[3]-box[1]) < result.width*result.height*0.01:
        raise PhotoValidationError('empty_mask', 'No clear product was found. Take a closer photograph of one item.')
    result = result.crop(box)
    result.thumbnail((640,640), Image.Resampling.LANCZOS)
    padding = max(12, round(max(result.size)*0.06))
    canvas = Image.new('RGBA',(result.width+padding*2,result.height+padding*2),(0,0,0,0))
    canvas.alpha_composite(result,(padding,padding))
    output=io.BytesIO();canvas.save(output,'PNG',optimize=True)
    return output.getvalue()

@app.get('/health')
def health():
    return {'ready': True, 'model': 'u2net'}

@app.post('/cutout')
def cutout(body: Cutout):
    if body.input_key.rsplit('/',1)[0] != body.output_key.rsplit('/',1)[0]:
        raise HTTPException(400,'Input and output must belong to the same capture')
    bucket_name=os.environ.get('CAPTURE_PHOTO_BUCKET')
    if not bucket_name:
        raise HTTPException(503,'Capture storage is not configured')
    stage = 'storage_metadata'
    try:
        bucket=storage.Client().bucket(bucket_name)
        original=bucket.blob(body.input_key)
        original.reload()
        if original.size is None or original.size > 6*1024*1024:
            raise PhotoValidationError('invalid_size', 'The source photo is too large')
        stage = 'storage_download'
        data = original.download_as_bytes(timeout=20)
        stage = 'processing'
        output=product_cutout(data)
        stage = 'storage_upload'
        bucket.blob(body.output_key).upload_from_string(output,content_type='image/png',timeout=30)
        return {'key':body.output_key,'bytes':len(output),'model':'u2net'}
    except Exception as error:
        # Diagnostics stay in protected runtime logs; no fabricated cutout.
        code = error.code if isinstance(error, PhotoValidationError) else 'unexpected'
        print('Product cutout failed:', 'stage='+stage, 'code='+code, 'type='+type(error).__name__, flush=True)
        if isinstance(error, PhotoValidationError):
            raise HTTPException(422, {'code': error.code}) from error
        raise HTTPException(502,'The product photo could not be cleaned.') from error

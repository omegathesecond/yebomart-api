import io
import unittest
from unittest.mock import MagicMock, patch
from PIL import Image,ImageDraw
import main

def photo():
    image=Image.new('RGB',(600,600),'#ddd9ce');d=ImageDraw.Draw(image)
    d.ellipse((170,490,440,545),fill='#99958a');d.rounded_rectangle((210,100,390,520),30,fill='#c92030');d.rectangle((240,65,360,110),fill='#d9d9d9');d.rectangle((213,240,387,370),fill='white');d.text((240,275),'YEBO QA',fill='black');d.text((260,310),'500 ml',fill='black')
    output=io.BytesIO();image.save(output,'JPEG');return output.getvalue()

class CutoutTest(unittest.TestCase):
    def test_rejects_invalid_and_oversized_files(self):
        for value in [b'',b'not a photo',b'x'*(6*1024*1024+1)]:
            with self.assertRaises(Exception):main.product_cutout(value)
    def test_mask_is_cropped_with_transparent_padding_and_original_pixels(self):
        source=Image.new('RGBA',(200,200),(0,0,0,0));ImageDraw.Draw(source).rectangle((70,30,130,170),fill=(225,35,40,255))
        with patch.object(main,'session',return_value=None),patch.object(main,'remove',return_value=source):result=Image.open(io.BytesIO(main.product_cutout(photo())))
        self.assertEqual(result.mode,'RGBA');self.assertEqual(result.getpixel((0,0))[3],0);self.assertLess(result.width,200);self.assertEqual(result.getpixel((result.width//2,result.height//2)),(225,35,40,255))
    def test_empty_mask_is_a_visible_failure(self):
        with patch.object(main,'session',return_value=None),patch.object(main,'remove',return_value=Image.new('RGBA',(200,200))):
            with self.assertRaisesRegex(ValueError,'No clear product'):main.product_cutout(photo())
    def test_real_u2net_keeps_the_product_and_removes_background(self):
        result=Image.open(io.BytesIO(main.product_cutout(photo())))
        self.assertEqual(result.mode,'RGBA');self.assertEqual(result.getpixel((0,0))[3],0);self.assertGreater(result.getchannel('A').getextrema()[1],200);self.assertLessEqual(max(result.size),720);self.assertLess(result.width,600)
    def test_key_validation_blocks_arbitrary_paths(self):
        with self.assertRaises(Exception):main.Cutout(input_key='../../secrets',output_key='foo')
    def test_failure_logs_safe_reason_without_customer_content(self):
        blob=MagicMock(size=123)
        blob.download_as_bytes.return_value=b'private image bytes'
        client=MagicMock()
        client.bucket.return_value.blob.return_value=blob
        body=main.Cutout(input_key='captures/shop/capture/original.jpg',output_key='captures/shop/capture/cutout.png')
        with patch.dict('os.environ',{'CAPTURE_PHOTO_BUCKET':'private-bucket'}), patch.object(main.storage,'Client',return_value=client), patch.object(main,'product_cutout',side_effect=main.PhotoValidationError('empty_mask','private detail')), patch('builtins.print') as log:
            with self.assertRaises(main.HTTPException) as raised: main.cutout(body)
        self.assertEqual(raised.exception.status_code,422)
        self.assertEqual(raised.exception.detail,{'code':'empty_mask'})
        message=' '.join(map(str,log.call_args.args))
        self.assertIn('stage=processing code=empty_mask',message)
        self.assertNotIn('private',message)

    def test_dependency_failure_remains_retryable(self):
        blob=MagicMock(size=123)
        blob.download_as_bytes.side_effect=RuntimeError('storage unavailable')
        client=MagicMock()
        client.bucket.return_value.blob.return_value=blob
        body=main.Cutout(input_key='captures/shop/capture/original.jpg',output_key='captures/shop/capture/cutout.png')
        with patch.dict('os.environ',{'CAPTURE_PHOTO_BUCKET':'private-bucket'}), patch.object(main.storage,'Client',return_value=client):
            with self.assertRaises(main.HTTPException) as raised: main.cutout(body)
        self.assertEqual(raised.exception.status_code,502)

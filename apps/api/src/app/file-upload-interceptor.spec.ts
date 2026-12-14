import {
  Controller,
  INestApplication,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Server } from 'http';
import request from 'supertest';

@Controller('upload')
class UploadTestController {
  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: Express.Multer.File | undefined) {
    return {
      name: file?.originalname ?? null,
      size: file?.size ?? null,
      content: file?.buffer.toString('utf8') ?? null,
    };
  }
}

describe('FileInterceptor multipart uploads', () => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [UploadTestController],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts a file in the expected field', async () => {
    const res = await request(server)
      .post('/upload')
      .attach('file', Buffer.from('%PDF-1.4 test'), 'test.pdf');

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      name: 'test.pdf',
      size: 13,
      content: '%PDF-1.4 test',
    });
  });

  it('returns 400 for a file in an unexpected field', async () => {
    const res = await request(server)
      .post('/upload')
      .attach('files', Buffer.from('%PDF-1.4 test'), 'test.pdf');

    expect(res.status).toBe(400);
  });

  it('returns 400 for a second file in the expected field', async () => {
    const res = await request(server)
      .post('/upload')
      .attach('file', Buffer.from('one'), 'one.pdf')
      .attach('file', Buffer.from('two'), 'two.pdf');

    expect(res.status).toBe(400);
  });

  it('returns 400 for a truncated multipart body', async () => {
    const res = await request(server)
      .post('/upload')
      .set('Content-Type', 'multipart/form-data; boundary=XYZ')
      .send(
        '--XYZ\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\n\r\nabc',
      );

    expect(res.status).toBe(400);
  });
});

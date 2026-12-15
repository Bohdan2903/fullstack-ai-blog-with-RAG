# Posts REST API

A small pet project: a REST API for blog posts built with **Node.js**, **Express 5** and **MongoDB (Mongoose)**, with image uploads.

## What's inside

- CRUD for posts (`author`, `title`, `content`, `picture`)
- Image upload via `express-fileupload`, files saved to `static/` with a UUID name
- Uploaded images served as static files
- Layered structure: router → controller → service → model
- Config via environment variables (`.env`)

## Tech stack

Node.js · Express 5 · MongoDB Atlas · Mongoose · express-fileupload · uuid · nodemon

## Project structure

```
index.js           # app entry: Express setup, DB connection, server start
router.js          # API routes
PostController.js  # request/response handling
PostService.js     # business logic
FileService.js     # saving uploaded files
Post.js            # Mongoose model
static/            # uploaded images
```

## Getting started

Requires Node.js 20.6+ (uses the built-in `--env-file` flag).

```bash
npm install
cp .env.example .env   # then put your MongoDB connection string in .env
npm run dev
```

The server runs on `http://localhost:5050` (or `PORT` from `.env`).

> On macOS, port 5000 is taken by AirPlay Receiver, which is why the default port is 5050.

## API

Base URL: `/api`

| Method | Endpoint      | Description                                                  |
| ------ | ------------- | ------------------------------------------------------------ |
| POST   | `/posts`      | Create a post (JSON, or `multipart/form-data` with an optional `picture` file) |
| GET    | `/posts`      | Get all posts                                                |
| GET    | `/posts/:id`  | Get a post by id                                             |
| PUT    | `/posts`      | Update a post (JSON body with `_id`)                         |
| DELETE | `/posts/:id`  | Delete a post by id                                          |

Uploaded images are available at `http://localhost:5050/<filename>`.

Errors are returned as `{ "message": "..." }` with `400` (invalid id / validation), `404` (post not found) or `500`.

### Example

```bash
curl -X POST http://localhost:5050/api/posts \
  -F author="John" -F title="Hello" -F content="First post" \
  -F picture=@./image.jpg
```

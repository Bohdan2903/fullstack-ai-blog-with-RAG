import mongoose, { type InferSchemaType } from 'mongoose';

// createdAt and updatedAt are set by Mongoose (timestamps). Posts from before they existed get them
// from npm run posts:backfill-dates (the creation time inside their ObjectId).
const PostSchema = new mongoose.Schema(
  {
    // The author's display name, copied from the user at creation (legacy posts: free text).
    author: { type: String, required: true, trim: true, maxlength: 100 },
    // The owner's user id (PostgreSQL users.id). Legacy posts have none and only admins may change them.
    authorId: { type: String, required: false, index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    content: { type: String, required: true, trim: true, maxlength: 100000 },
    picture: { type: String, required: false },
    // Normalized by tags.ts (lower case, letters/digits/dashes); filtering uses the index below.
    tags: {
      type: [String],
      default: [],
      validate: { validator: (tags: string[]) => tags.length <= 5, message: 'A post can have at most 5 tags' },
    },
  },
  { timestamps: true },
);

PostSchema.index({ tags: 1 });

// The stored fields, inferred from the schema (one source of truth for the shape of a post).
export type PostFields = InferSchemaType<typeof PostSchema>;

export default mongoose.model('Post', PostSchema);

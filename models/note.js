/**
 * models/note.js  — FIXED
 *
 * All AI-generated content lives exclusively in aiContent.
 * Added questionHistory for storing previous question generations.
 */

const mongoose = require("mongoose");

// ── Sub-schemas for typed AI arrays ──────────────────────────────────────────

/**
 * A single MCQ question generated for the Quiz feature.
 */
const quizItemSchema = new mongoose.Schema(
  {
    question: { type: String, required: true },
    options: { type: [String], required: true },
    answer: { type: String, required: true },
  },
  { _id: false }
);

/**
 * A single flashcard.
 */
const flashcardItemSchema = new mongoose.Schema(
  {
    front: { type: String, required: true },
    back: { type: String, required: true },
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ["user", "assistant"],
      required: true,
    },

    content: {
      type: String,
      required: true,
    },

    feedback: {
      type: String,
      enum: ["like", "dislike", null],
      default: null,
    },

    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const chatSessionSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      default: "New Chat",
    },

    messages: {
      type: [messageSchema],
      default: [],
    },

    lastMessage: {
      type: String,
      default: "",
    },

    createdAt: {
      type: Date,
      default: Date.now,
    },

    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);
/**
 * A single question (with importance flag) for the Important Questions feature.
 */
const questionItemSchema = new mongoose.Schema(
  {
    text: { type: String, required: true },
    isImportant: { type: Boolean, default: false },
    markedAt: { type: Date, default: null },
  },
  { _id: false }
);

/**
 * A previous question set saved to history during regeneration.
 */
const questionHistoryItemSchema = new mongoose.Schema(
  {
    questions: { type: [questionItemSchema], required: true },
    generatedAt: { type: Date, required: true },
    importantCount: { type: Number, default: 0 },
    totalCount: { type: Number, required: true },
  },
  { _id: true }
);

// ── aiContent sub-schema ─────────────────────────────────────────────────────

const simplifyHistoryItemSchema = new mongoose.Schema(
  {
    content: { type: String, required: true },
    generatedAt: { type: Date, required: true },
    wordCount: { type: Number, default: 0 },
    readingTime: { type: String, default: "1 min" },
  },
  { _id: true }
);

const aiContentSchema = new mongoose.Schema(
  {
    summary: { type: String, default: "" },
    quiz: { type: [quizItemSchema], default: [] },
    flashcards: { type: [flashcardItemSchema], default: [] },
    questions: { type: [questionItemSchema], default: [] },
    simplify: { type: String, default: "" },
    generatedAt: { type: Date, default: null },
    questionHistory: { type: [questionHistoryItemSchema], default: [] },
    simplifyHistory: { type: [simplifyHistoryItemSchema], default: [] },
  },
  { _id: false }
);
// ── Main Note schema ──────────────────────────────────────────────────────────

const noteSchema = new mongoose.Schema(
  {
    // ── Core note fields ────────────────────────────────────────────────────
    title: {
      type: String,
      required: true,
    },

    subject: {
      type: String,
      required: true,
    },

    content: {
      type: String,
      default: "",
    },

    extractedText: {
      type: String,
      default: "",
    },

    pdfFile: {
      type: String,
      default: "",
    },

    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },

    isFavorite: {
      type: Boolean,
      default: false,
    },

    tags: {
      type: [String],
      default: [],
    },

    // ── Chat history ────────────────────────────────────────────────────────
    chats: {
      type: [chatSessionSchema],
      default: [],
    },
    // ── All AI-generated content (consolidated) ─────────────────────────────
    aiContent: {
      type: aiContentSchema,
      default: () => ({}),
    },

    aiHistory: [
      {
        type: {
          type: String,
          enum: [
            "summary",
            "quiz",
            "flashcards",
            "importantQuestions",
            "simplify",
            "chat"
          ]
        },

        content: mongoose.Schema.Types.Mixed,

        createdAt: {
          type: Date,
          default: Date.now
        }
      }
    ]
  },
  { timestamps: true }
);

module.exports = mongoose.model("Note", noteSchema);
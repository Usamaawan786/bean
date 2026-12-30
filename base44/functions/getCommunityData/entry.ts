import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { publicPost, publicComment, rateLimit } from '../../shared/communityView.ts';

// Public, sanitized reads for the Community pages. Runs without sign-in on purpose:
// it never returns an email address, only display names, pictures and counts.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const viewer = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    const body = await req.json().catch(() => ({}));
    const action = body.action || 'feed';
    const svc = base44.asServiceRole.entities;

    const officialMap = async (emails) => {
      const map = {};
      const list = [...new Set(emails.filter(Boolean))];
      if (!list.length) return map;
      const { items } = await svc.Customer.filter({ user_email: { $in: list } }, { limit: 200 });
      for (const c of items || []) if (c.is_bean_official) map[c.user_email] = true;
      return map;
    };

    if (action === 'feed') {
      const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 100);
      const { items: posts } = await svc.CommunityPost.filter(
        { moderation_status: { $nin: ['hidden', 'removed'] } },
        { sort: '-created_date', limit }
      );

      const ids = posts.map((p) => p.id);
      const groups = {};
      if (ids.length) {
        const { items: comments } = await svc.Comment.filter(
          { post_id: { $in: ids } },
          { sort: 'created_date', limit: 1000 }
        );
        for (const c of comments || []) {
          const g = groups[c.post_id] || (groups[c.post_id] = { count: 0, first: null });
          g.count += 1;
          if (!g.first) g.first = c;
        }
      }

      const official = await officialMap(posts.map((p) => p.author_email));
      const out = posts.map((p) => {
        const g = groups[p.id];
        return publicPost(p, viewer, {
          isBeanOfficial: !!official[p.author_email],
          commentsCount: g ? g.count : (p.comments_count || 0),
          topComment: g?.first ? publicComment(g.first, viewer) : null,
          adminEmail: viewer?.role === 'admin' ? p.author_email : null,
        });
      });

      return Response.json({ posts: out });
    }

    if (action === 'post') {
      if (!body.postId) return Response.json({ error: 'postId is required' }, { status: 400 });
      const post = await svc.CommunityPost.get(body.postId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!post) return Response.json({ post: null });
      if (['hidden', 'removed'].includes(post.moderation_status)) return Response.json({ post: null });

      const { items: comments } = await svc.Comment.filter({ post_id: post.id }, { sort: 'created_date', limit: 200 });
      const official = await officialMap([post.author_email]);
      return Response.json({
        post: publicPost(post, viewer, {
          isBeanOfficial: !!official[post.author_email],
          commentsCount: (comments || []).length,
          topComment: comments?.[0] ? publicComment(comments[0], viewer) : null,
          adminEmail: viewer?.role === 'admin' ? post.author_email : null,
        }),
      });
    }

    if (action === 'comments') {
      if (!body.postId) return Response.json({ error: 'postId is required' }, { status: 400 });
      const { items } = await svc.Comment.filter({ post_id: body.postId }, { sort: 'created_date', limit: 500 });
      return Response.json({ comments: (items || []).map((c) => publicComment(c, viewer)) });
    }

    // App users are only readable through the positional forms.
    const allUsers = async () => {
      const rows = [];
      for (let skip = 0; ; skip += 200) {
        const page = await svc.User.list('-created_date', 200, skip);
        rows.push(...page);
        if (page.length < 200) break;
      }
      return rows;
    };

    // Sanitized picker list for @mentions: names and pictures only, never emails.
    if (action === 'directory') {
      const { items: customers } = await svc.Customer.filter({}, { sort: '-created_date', limit: 500 });
      const users = await allUsers();
      const idByEmail = {};
      for (const u of users) if (u.email) idByEmail[u.email.toLowerCase()] = u.id;

      const directory = (customers || [])
        .map((c) => ({
          user_id: idByEmail[String(c.user_email || '').toLowerCase()] || null,
          display_name: c.display_name || null,
          profile_picture: c.profile_picture || null,
          is_bean_official: !!c.is_bean_official,
          tier: c.tier || null,
        }))
        .filter((d) => d.user_id && d.display_name)
        .slice(0, 300);

      return Response.json({ directory });
    }

    if (action === 'profile') {
      let userId = body.userId || null;
      const findUser = async (query) => {
        const rows = await svc.User.filter(query, '-created_date', 5, 0);
        return rows?.[0] || null;
      };

      let target = null;
      if (userId) {
        target = await findUser({ id: userId });
      } else if (body.email) {
        target = await findUser({ email: String(body.email).trim().toLowerCase() });
      }
      if (!target) return Response.json({ profile: null });
      userId = target.id;

      const { items: posts } = await svc.CommunityPost.filter(
        {
          $and: [
            { $or: [{ author_user_id: userId }, { created_by_id: userId }] },
            { moderation_status: { $nin: ['hidden', 'removed'] } },
          ],
        },
        { sort: '-created_date', limit: 50 }
      );

      const { items: customers } = await svc.Customer.filter({ user_email: target.email }, { limit: 1 });
      const customer = customers?.[0];
      const followers = Array.isArray(target.followers) ? target.followers : [];
      const following = Array.isArray(target.following) ? target.following : [];
      const viewerFollowing = Array.isArray(viewer?.following) ? viewer.following : [];

      return Response.json({
        profile: {
          user_id: target.id,
          display_name: target.display_name || target.full_name || 'Member',
          profile_picture: target.profile_picture || null,
          badges: posts?.[0]?.author_badges || [],
          is_bean_official: !!customer?.is_bean_official,
          is_verified: !!target.is_verified,
          post_count: (posts || []).length,
          follower_count: followers.length,
          following_count: following.length,
          is_following: viewerFollowing.includes(userId) || viewerFollowing.includes(target.email),
          is_me: viewer?.id === target.id,
          admin_email: viewer?.role === 'admin' ? target.email : null,
          posts: (posts || []).map((p) => publicPost(p, viewer, {
            isBeanOfficial: !!customer?.is_bean_official,
            adminEmail: viewer?.role === 'admin' ? p.author_email : null,
          })),
        },
      });
    }

    return Response.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    const limited = rateLimit(error);
    if (limited) return limited;
    return Response.json({ error: error.message }, { status: 500 });
  }
}
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { rateLimit } from '../../shared/communityView.ts';

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { postId, optionId } = await req.json().catch(() => ({}));
    if (!postId || !optionId) return Response.json({ error: 'Missing postId or optionId' }, { status: 400 });

    const post = await base44.asServiceRole.entities.CommunityPost.get(postId)
      .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!post) return Response.json({ error: 'Post not found' }, { status: 404 });

    const options = post.poll_options || [];
    const voterData = {
      email: user.email,
      name: user.display_name || user.full_name || 'Member',
      picture: user.profile_picture || null,
    };

    const updatedOptions = options.map((o) => {
      const filteredVoters = (o.voted_by || []).filter((v) => v.email !== user.email);
      if (o.id === optionId) {
        const alreadyVotedHere = (o.voted_by || []).some((v) => v.email === user.email);
        if (alreadyVotedHere) return { ...o, voted_by: filteredVoters };
        return { ...o, voted_by: [...filteredVoters, voterData] };
      }
      return { ...o, voted_by: filteredVoters };
    });

    await base44.asServiceRole.entities.CommunityPost.update(postId, { poll_options: updatedOptions });

    // Return the public shape only — voter emails never leave the server.
    const publicOptions = updatedOptions.map((o) => {
      const voters = o.voted_by || [];
      return {
        id: o.id,
        text: o.text,
        count: voters.length,
        voters: voters.slice(0, 20).map((v) => ({ name: v.name || 'Member', picture: v.picture || null })),
        my_vote: voters.some((v) => v.email === user.email),
      };
    });

    return Response.json({ success: true, poll_options: publicOptions });
  } catch (error) {
    const limited = rateLimit(error);
    if (limited) return limited;
    return Response.json({ error: error.message }, { status: 500 });
  }
}
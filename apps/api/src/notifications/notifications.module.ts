import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NovuSubscriberController } from './novu-subscriber.controller';
import { NovuSubscriberService } from './novu-subscriber.service';

@Module({
  imports: [AuthModule],
  controllers: [NovuSubscriberController],
  providers: [NovuSubscriberService],
})
export class NotificationsModule {}
